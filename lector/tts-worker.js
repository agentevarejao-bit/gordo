/* LECTOR — voz natural (Piper/VITS) rodando no próprio aparelho.
   Modelo de voz: baixado uma vez do Hugging Face e guardado no aparelho (Cache Storage). */
importScripts('tts/ort.wasm.min.js','tts/piper_phonemize.js');
ort.env.wasm.wasmPaths=new URL('tts/',self.location.href).href;
ort.env.wasm.numThreads=1;
const HF='https://huggingface.co/diffusionstudio/piper-voices/resolve/main';
const PHON=new URL('tts/piper_phonemize',self.location.href).href;
const CACHE='voices-piper';
let session=null,cfg=null,voicePath=null;

async function cached(url){try{const c=await caches.open(CACHE);return await c.match(url)}catch(e){return null}}
async function fetchCached(url,onProgress){
  const hit=await cached(url);if(hit)return await hit.blob();
  const res=await fetch(url);if(!res.ok)throw new Error('download falhou ('+res.status+')');
  const total=+(res.headers.get('Content-Length')||0);let loaded=0;const chunks=[];
  if(res.body&&res.body.getReader){const rd=res.body.getReader();for(;;){const{done,value}=await rd.read();if(done)break;chunks.push(value);loaded+=value.length;onProgress&&onProgress(loaded,total)}}
  else chunks.push(new Uint8Array(await res.arrayBuffer()));
  const blob=new Blob(chunks);
  try{const c=await caches.open(CACHE);await c.put(url,new Response(blob))}catch(e){}
  return blob;
}
// fonemizador (espeak-ng): os arquivos (18 MB de dados) são baixados uma única vez,
// guardados no aparelho e reaproveitados em memória entre as frases
let phonData=null,phonMod=null,phonLoading=null;
function phonAssets(){
  if(phonData&&phonMod)return Promise.resolve();
  if(!phonLoading)phonLoading=(async()=>{
    const [w,d]=await Promise.all([fetchCached(PHON+'.wasm'),fetchCached(PHON+'.data')]);
    phonMod=await WebAssembly.compile(await w.arrayBuffer());
    phonData=await d.arrayBuffer();
  })().catch(e=>{phonLoading=null;throw e});
  return phonLoading;
}
async function phonemize(text){
  await phonAssets();
  return new Promise((resolve,reject)=>{
    let done=false;const t=setTimeout(()=>{if(!done){done=true;reject(new Error('fonemizador sem resposta'))}},30000);
    createPiperPhonemize({
      print:l=>{if(done)return;try{const ids=JSON.parse(l).phoneme_ids;done=true;clearTimeout(t);resolve(ids)}catch(e){}},
      printErr:()=>{},
      locateFile:f=>f.endsWith('.wasm')?PHON+'.wasm':f.endsWith('.data')?PHON+'.data':f,
      getPreloadedPackage:()=>phonData,
      instantiateWasm:(imports,cb)=>{WebAssembly.instantiate(phonMod,imports).then(inst=>cb(inst)).catch(e=>{if(!done){done=true;clearTimeout(t);reject(e)}});return{}}
    }).then(m=>m.callMain(['-l',(cfg.espeak&&cfg.espeak.voice)||'pt-br','--input',JSON.stringify([{text}]),'--espeak_data','/espeak-ng-data'])).catch(e=>{if(!done){done=true;clearTimeout(t);reject(e)}});
  });
}
const pair=x=>typeof x==='string'?{m:x,c:x+'.json'}:x;
async function firstCached(urls){for(const x of urls.map(pair)){if(await cached(x.c)&&await cached(x.m))return x}return null}
self.onmessage=async e=>{
  const m=e.data;
  try{
    if(m.type==='status'){
      const urls=m.urls||[m.url||HF+'/'+m.path];
      postMessage({type:'status',id:m.id,downloaded:!!(await firstCached(urls))});return;
    }
    if(m.type==='init'){
      const urls=(m.urls||[m.url||HF+'/'+m.path]).map(pair);
      if(session&&urls.some(x=>x.m===voicePath)){postMessage({type:'ready',id:m.id,cfg:{space:spaceId(),skip:skipIds()}});return}
      session=null;let model=null,lastErr=null;
      const order=[];const hit=await firstCached(urls);if(hit)order.push(hit);for(const x of urls)if(x!==hit)order.push(x);
      for(const x of order){
        try{
          const c=JSON.parse(await (await fetchCached(x.c)).text());
          const mb=await fetchCached(x.m,(l,t)=>postMessage({type:'progress',id:m.id,loaded:l,total:t}));
          cfg=c;model=mb;voicePath=x.m;break;
        }catch(e){lastErr=e}
      }
      if(!model)throw lastErr||new Error('voz não encontrada');
      postMessage({type:'progress',id:m.id,loaded:1,total:1,phase:'preparando'});
      session=await ort.InferenceSession.create(await model.arrayBuffer(),{executionProviders:['wasm']});
      await phonAssets();
      postMessage({type:'ready',id:m.id,cfg:{space:spaceId(),skip:skipIds()}});return;
    }
    if(m.type==='synth'){
      if(!session)throw new Error('voz não carregada');
      const ids=await phonemize(m.text);
      const inf=cfg.inference||{};
      const feeds={
        input:new ort.Tensor('int64',BigInt64Array.from(ids,x=>BigInt(x)),[1,ids.length]),
        input_lengths:new ort.Tensor('int64',BigInt64Array.from([BigInt(ids.length)]),[1]),
        scales:new ort.Tensor('float32',Float32Array.from([(inf.noise_scale??0.667)*1.12,(inf.length_scale??1)/(m.rate||1),Math.min(1,(inf.noise_w??0.8)*1.1)]),[3]) // um pouco mais de variação: fala menos monótona
      };
      if(cfg.speaker_id_map&&Object.keys(cfg.speaker_id_map).length)feeds.sid=new ort.Tensor('int64',BigInt64Array.from([0n]),[1]);
      const out=await session.run(feeds);
      const pcm=new Float32Array(out.output.data);
      postMessage({type:'audio',id:m.id,pcm,sr:cfg.audio.sample_rate,ids},[pcm.buffer]);return;
    }
    if(m.type==='ipa'){ // pronúncia de várias palavras numa língua (ex.: en-us)
      await phonAssets();
      const out=await new Promise((resolve,reject)=>{const res=[];const t=setTimeout(()=>resolve(res),30000);
        createPiperPhonemize({getPreloadedPackage:()=>phonData,instantiateWasm:(imports,cb)=>{WebAssembly.instantiate(phonMod,imports).then(i=>cb(i)).catch(reject);return{}},print:l=>{try{res.push(JSON.parse(l).phonemes.join(''))}catch(e){res.push('')}if(res.length>=m.words.length){clearTimeout(t);resolve(res)}},printErr:()=>{},
          locateFile:f=>f.endsWith('.wasm')?PHON+'.wasm':f.endsWith('.data')?PHON+'.data':f})
        .then(mod=>mod.callMain(['-l',m.lang,'--input',JSON.stringify(m.words.map(text=>({text}))),'--espeak_data','/espeak-ng-data'])).catch(reject)});
      postMessage({type:'ipa',id:m.id,ipa:out});return;
    }
    if(m.type==='phon'){cfg=cfg||{espeak:{voice:'pt-br'}};const ids=await phonemize(m.text);postMessage({type:'phon',id:m.id,ids});return}
    if(m.type==='remove'){const urls=(m.urls||[m.url||HF+'/'+m.path]).map(pair);const c=await caches.open(CACHE);for(const x of urls){await c.delete(x.m);await c.delete(x.c)}session=null;postMessage({type:'removed',id:m.id});return}
  }catch(err){postMessage({type:'error',id:m.id,message:String(err&&err.message||err)})}
};
function skipIds(){const m=cfg&&cfg.phoneme_id_map||{};const out=[];for(const k in m){if(/^[ˈˌ.,;:!?¡¿—–…"«»()\-]$/.test(k))out.push(...m[k])}return out}
function spaceId(){const m=cfg&&cfg.phoneme_id_map;return m&&m[' ']?m[' '][0]:3}

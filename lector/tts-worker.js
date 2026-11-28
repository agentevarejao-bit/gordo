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
function phonemize(text){
  return new Promise((resolve,reject)=>{
    let done=false;const t=setTimeout(()=>{if(!done)reject(new Error('fonemizador sem resposta'))},20000);
    createPiperPhonemize({
      print:l=>{if(done)return;try{const ids=JSON.parse(l).phoneme_ids;done=true;clearTimeout(t);resolve(ids)}catch(e){}},
      printErr:()=>{},
      locateFile:f=>f.endsWith('.wasm')?PHON+'.wasm':f.endsWith('.data')?PHON+'.data':f
    }).then(m=>m.callMain(['-l',cfg.espeak.voice,'--input',JSON.stringify([{text}]),'--espeak_data','/espeak-ng-data'])).catch(e=>{if(!done){done=true;clearTimeout(t);reject(e)}});
  });
}
async function firstCached(urls){for(const u of urls){if(await cached(u+'.json')&&await cached(u))return u}return null}
async function resolveUrl(urls){
  const c=await firstCached(urls);if(c)return c;
  let lastErr=null;
  for(const u of urls){try{const r=await fetch(u+'.json',{method:'GET'});if(r.ok){const b=await r.blob();try{const ca=await caches.open(CACHE);await ca.put(u+'.json',new Response(b))}catch(e){}return u}lastErr=new Error('voz não encontrada ('+r.status+')')}catch(e){lastErr=e}}
  throw lastErr||new Error('voz não encontrada');
}
self.onmessage=async e=>{
  const m=e.data;
  try{
    if(m.type==='status'){
      const urls=m.urls||[m.url||HF+'/'+m.path];
      postMessage({type:'status',id:m.id,downloaded:!!(await firstCached(urls))});return;
    }
    if(m.type==='init'){
      const urls=m.urls||[m.url||HF+'/'+m.path];
      if(session&&urls.includes(voicePath)){postMessage({type:'ready',id:m.id,cfg:{space:spaceId(),skip:skipIds()}});return}
      const U=await resolveUrl(urls);voicePath=U;session=null;
      cfg=JSON.parse(await (await fetchCached(U+'.json')).text());
      const model=await fetchCached(U,(l,t)=>postMessage({type:'progress',id:m.id,loaded:l,total:t}));
      postMessage({type:'progress',id:m.id,loaded:1,total:1,phase:'preparando'});
      session=await ort.InferenceSession.create(await model.arrayBuffer(),{executionProviders:['wasm']});
      postMessage({type:'ready',id:m.id,cfg:{space:spaceId(),skip:skipIds()}});return;
    }
    if(m.type==='synth'){
      if(!session)throw new Error('voz não carregada');
      const ids=await phonemize(m.text);
      const inf=cfg.inference||{};
      const feeds={
        input:new ort.Tensor('int64',BigInt64Array.from(ids,x=>BigInt(x)),[1,ids.length]),
        input_lengths:new ort.Tensor('int64',BigInt64Array.from([BigInt(ids.length)]),[1]),
        scales:new ort.Tensor('float32',Float32Array.from([inf.noise_scale??0.667,(inf.length_scale??1)/(m.rate||1),inf.noise_w??0.8]),[3])
      };
      if(cfg.speaker_id_map&&Object.keys(cfg.speaker_id_map).length)feeds.sid=new ort.Tensor('int64',BigInt64Array.from([0n]),[1]);
      const out=await session.run(feeds);
      const pcm=new Float32Array(out.output.data);
      postMessage({type:'audio',id:m.id,pcm,sr:cfg.audio.sample_rate,ids},[pcm.buffer]);return;
    }
    if(m.type==='phon'){cfg=cfg||{espeak:{voice:'pt-br'}};const ids=await phonemize(m.text);postMessage({type:'phon',id:m.id,ids});return}
    if(m.type==='remove'){const urls=m.urls||[m.url||HF+'/'+m.path];const c=await caches.open(CACHE);for(const U of urls){await c.delete(U);await c.delete(U+'.json')}session=null;postMessage({type:'removed',id:m.id});return}
  }catch(err){postMessage({type:'error',id:m.id,message:String(err&&err.message||err)})}
};
function skipIds(){const m=cfg&&cfg.phoneme_id_map||{};const out=[];for(const k in m){if(/^[ˈˌ.,;:!?¡¿—–…"«»()\-]$/.test(k))out.push(...m[k])}return out}
function spaceId(){const m=cfg&&cfg.phoneme_id_map;return m&&m[' ']?m[' '][0]:3}

// LECTOR — codificador MP3 do audiolivro (lamejs, LGPL-3.0: ab/LICENSE-lamejs.txt)
importScripts('ab/lame.min.js');
let enc=null;
onmessage=e=>{
  const m=e.data;
  try{
    if(m.type==='start'){enc=new lamejs.Mp3Encoder(1,m.sr,m.kbps||48);postMessage({type:'ok',id:m.id});return}
    if(m.type==='push'){
      const f=m.pcm,n=f.length,i16=new Int16Array(n);
      for(let i=0;i<n;i++){const x=f[i]>1?1:f[i]<-1?-1:f[i];i16[i]=x<0?x*32768:x*32767}
      const out=[];for(let i=0;i<n;i+=1152){const b=enc.encodeBuffer(i16.subarray(i,Math.min(n,i+1152)));if(b.length)out.push(new Uint8Array(b))}
      postMessage({type:'chunk',id:m.id,chunks:out},out.map(x=>x.buffer));return}
    if(m.type==='end'){const b=enc.flush();enc=null;const c=new Uint8Array(b);postMessage({type:'chunk',id:m.id,chunks:[c]},[c.buffer]);return}
  }catch(err){postMessage({type:'error',id:m.id,message:String(err&&err.message||err)})}
};

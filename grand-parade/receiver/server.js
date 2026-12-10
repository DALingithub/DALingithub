'use strict';
const http=require('node:http');
const crypto=require('node:crypto');
const PORT=Number(process.env.PORT||10000);
const SECRET=process.env.CALM_API_KEY||'';
const ALLOW_ORIGIN=process.env.ALLOW_ORIGIN||'https://dalingithub.github.io';
const ALLOWED_ORIGINS=new Set([ALLOW_ORIGIN,'https://antiphonon.com','https://www.antiphonon.com']);
const MAX_SIZE=65536;
const MAX_ROWS=100;
// Provisional musical reference only, not a health threshold or calibrated conversion.
const PM25_MUSIC_REF=Number(process.env.PM25_MUSIC_REF||35);
if(!Number.isFinite(PM25_MUSIC_REF)||PM25_MUSIC_REF<=0)throw new Error('PM25_MUSIC_REF must be positive');
const peers=new Set();
// Keep each sensor type independently. A device/channel can have both PM and capacitance.
const latest=new Map();
function cors(req,res){const o=req.headers.origin;if(o&&ALLOWED_ORIGINS.has(o)){res.setHeader('Access-Control-Allow-Origin',o);res.setHeader('Vary','Origin');}res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');}
function json(res,status,obj){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(obj));}
function authorized(req){const header=req.headers.authorization||'';const token=header.startsWith('Bearer ')?header.slice(7):'';if(!SECRET||!token)return false;const a=Buffer.from(token),b=Buffer.from(SECRET);return a.length===b.length&&crypto.timingSafeEqual(a,b);}
function receive(req,res){
  if(!authorized(req))return json(res,401,{error:'Unauthorized. Set CALM_API_KEY and send Authorization: Bearer <key>.'});
  let size=0,parts=[],tooLarge=false;
  req.on('data',b=>{size+=b.length;if(size>MAX_SIZE){tooLarge=true;parts=[];}else if(!tooLarge)parts.push(b);});
  req.on('end',()=>{
    if(tooLarge)return json(res,413,{error:'Request body too large'});
    let body;try{body=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{return json(res,400,{error:'Invalid JSON'});}
    const rows=Array.isArray(body)?body:[body];
    if(!rows.length||rows.length>MAX_ROWS)return json(res,400,{error:'Send 1–'+MAX_ROWS+' readings'});
    const normalized=[];
    for(const r of rows){
      // The Antiphonon CALM device/channel ID is separate from the LIG element's label.
      if(!r||typeof r.device_id!=='string'||!/^CALM-(0[1-9]|[1-9][0-9]{1,4})$/.test(r.device_id))
        return json(res,422,{error:'device_id must be an Antiphonon channel such as CALM-01 (CALM-01, CALM-02, ...)' });
      const timestamp=typeof r.timestamp==='string'&&Number.isFinite(Date.parse(r.timestamp))?r.timestamp:new Date().toISOString();
      if(r.sensor==='AD7746'||r.cap_pf!==undefined){
        if(r.sensor!=='AD7746')return json(res,422,{error:'LIG readings require sensor: AD7746'});
        if(typeof r.cap_pf!=='number'||!Number.isFinite(r.cap_pf)||Math.abs(r.cap_pf)>10000)
          return json(res,422,{error:'cap_pf must be a finite numeric capacitance value in pF'});
        if(['pm1','pm2_5','pm10','index'].some(k=>r[k]!==undefined))
          return json(res,422,{error:'Send AD7746 capacitance and SPS30 PM as separate readings'});
        normalized.push({device_id:r.device_id,timestamp,sensor:'AD7746',cap_pf:r.cap_pf,cap_unit:'pF',source:'ad7746_cap'});
        continue;
      }
      // Unchanged SPS30 / legacy index semantics.
      const legacy=typeof r.index==='number'&&Number.isFinite(r.index)&&r.index>=0&&r.index<=1;
      const pmFields=['pm1','pm2_5','pm10'];
      const pm={};
      for(const field of pmFields){
        if(r[field]===undefined||r[field]===null)continue;
        if(typeof r[field]!=='number'||!Number.isFinite(r[field])||r[field]<0||r[field]>10000)
          return json(res,422,{error:field+' must be a finite nonnegative number in µg/m³ (0–10000)'});
        pm[field]=r[field];
      }
      const hasPm=Object.keys(pm).length>0;
      if(!legacy&&!hasPm)
        return json(res,422,{error:'Supply AD7746 cap_pf, index [0,1] or at least one of pm1, pm2_5, pm10 (µg/m³)'});
      // Prefer measured PM whenever present; never overwrite the original readings.
      const selected=pm.pm2_5!==undefined?'pm2_5':pm.pm10!==undefined?'pm10':'pm1';
      const index=hasPm?Math.max(0,Math.min(1,pm[selected]/PM25_MUSIC_REF)):r.index;
      normalized.push({
        device_id:r.device_id,timestamp,index,source:hasPm?'sps30_pm':'external_normalized',
        ...(hasPm?{pm,pm_unit:'ug/m3',mapping:{method:'linear_clamped_demo',field:selected,reference_ug_m3:PM25_MUSIC_REF,provisional:true}}:{})
      });
    }
    // Publish only after validating the complete batch (atomic acceptance).
    for(const d of normalized){
      const streamKind=d.source==='ad7746_cap'?'AD7746':d.source==='sps30_pm'?'SPS30':'legacy';
      latest.set(d.device_id+':'+streamKind,d);
      const event='data: '+JSON.stringify(d)+'\n\n';
      for(const client of peers){try{client.write(event)}catch{peers.delete(client)}}
    }
    return json(res,202,{accepted:normalized.length,subscribers:peers.size});
  });
}
const server=http.createServer((req,res)=>{
  cors(req,res);if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
  const path=new URL(req.url,'http://localhost').pathname;
  if(req.method==='GET'&&path==='/health'){
    const ids=new Set([...latest.values()].map(x=>x.device_id));
    const ligCount=[...latest.values()].filter(x=>x.source==='ad7746_cap').length;
    return json(res,200,{ok:true,service:'grand-parade-receiver',connected_clients:peers.size,devices_seen:ids.size,sensor_streams_seen:latest.size,lig_streams_seen:ligCount});
  }
  if(req.method==='POST'&&path==='/api/readings'){
    res.once('close',()=>{
      const status=res.writableFinished?res.statusCode:'aborted';
      console.log(new Date().toISOString()+' POST /api/readings '+status);
    });
    return receive(req,res);
  }
  if(req.method==='GET'&&path==='/api/stream'){
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
    res.write('retry: 3000\n\n');for(const d of latest.values())res.write('data: '+JSON.stringify(d)+'\n\n');
    peers.add(res);req.on('close',()=>peers.delete(res));return;
  }
  return json(res,404,{error:'Not found',endpoints:['GET /health','POST /api/readings','GET /api/stream']});
});
setInterval(()=>{for(const res of peers){try{res.write(': keepalive\n\n')}catch{peers.delete(res)}}},25000).unref();
server.listen(PORT,'0.0.0.0',()=>console.log('Grand Parade receiver listening on',PORT));

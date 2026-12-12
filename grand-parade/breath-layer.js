/* The Grand Parade — recorded breathing layer.
   A = exhalation, B = inhalation, rapid = optional Procession texture.
   This layer does NOT infer real breathing from LIG or PM measurements. */
(function(){
'use strict';
const ASSETS={
  exhale:'assets/breath/phase_A_stronger_airflow.mp3',
  inhale:'assets/breath/phase_B_lighter_airflow.mp3',
  rapid:'assets/breath/rapid_breath_texture.mp3'
};
const clamp=(x,lo,hi)=>Math.min(hi,Math.max(lo,x));
function hash(id){
 let h=2166136261;
 for(const ch of String(id)){h^=ch.charCodeAt(0);h=Math.imul(h,16777619);}
 return h>>>0;
}
class BreathLayer{
 constructor(context,onStatus){
  this.ctx=context;this.onStatus=typeof onStatus==='function'?onStatus:()=>{};
  this.enabled=true;this.ready=false;this.buffers={};this.states=new Map();this.loading=null;
  this.playing=new Set();
 }
 async load(){
  if(this.loading)return this.loading;
  this.onStatus('loading');
  this.loading=Promise.all(Object.entries(ASSETS).map(async([name,path])=>{
   const response=await fetch(path,{cache:'force-cache'});
   if(!response.ok)throw new Error(name+': HTTP '+response.status);
   const buffer=await this.ctx.decodeAudioData(await response.arrayBuffer());
   return [name,buffer];
  })).then(entries=>{
   this.buffers=Object.fromEntries(entries);this.ready=true;
   this.onStatus(this.enabled?'ready':'off');
  }).catch(error=>{
   this.ready=false;this.onStatus('missing');
   console.warn('Grand Parade breathing audio unavailable:',error.message);
  });
  return this.loading;
 }
 setEnabled(enabled){
  this.enabled=Boolean(enabled);
  this.onStatus(!this.ready?'loading':this.enabled?'ready':'off');
  if(!this.enabled){
   this.states.clear();
   for(const voice of this.playing){
    const now=this.ctx.currentTime;
    voice.gain.cancelScheduledValues(now);
    voice.gain.setValueAtTime(Math.max(0,voice.gain.value),now);
    voice.gain.linearRampToValueAtTime(0,now+.08);
   }
  }
 }
 reset(){this.states.clear();}
 schedule(when,tracks,movement,solo,cue=null){
  if(!this.ready||!this.enabled)return;
  const current=new Set(tracks.map(v=>v.id));
  for(const id of this.states.keys())if(!current.has(id))this.states.delete(id);
  for(const voice of tracks){
   if(!voice.ready||!voice.bus||voice.muted||(solo!==null&&solo!==voice.id))continue;
   let state=this.states.get(voice.id);
   if(!state){
    state={next:when+.10+(hash(voice.id)%650)/1000,phase:hash(voice.id)%2,cycles:0};
    this.states.set(voice.id,state);
   }
   if(!cue&&state.next>when+.17)continue;
   const start=cue?when:Math.max(when,state.next);
   const rapid=movement===1&&state.cycles>0&&state.cycles%7===0;
   const type=cue?.sample??(rapid?'rapid':state.phase%2===0?'exhale':'inhale');
   const buffer=this.buffers[type],source=this.ctx.createBufferSource();
   source.buffer=buffer;
   source.playbackRate.value=.97+(hash(voice.id)%70)/1000;
   const duration=Math.min(buffer.duration/source.playbackRate.value,cue?.maxDuration??Infinity);
   const envelope=this.ctx.createGain();
   const strength=type==='exhale'?.39:type==='inhale'?1.05:.20;
   const amplitude=strength*(cue ? .4 : 1)*clamp(.87+(hash(voice.id)%27)/100,.7,1.2);
   envelope.gain.setValueAtTime(0,start);
   envelope.gain.linearRampToValueAtTime(amplitude,start+Math.min(.10,duration/4));
   envelope.gain.setValueAtTime(amplitude,Math.max(start+.12,start+duration-.14));
   envelope.gain.linearRampToValueAtTime(0,start+duration);
   source.connect(envelope);envelope.connect(voice.bus);
   const playing={source,gain:envelope.gain};
   this.playing.add(playing);
   source.onended=()=>{this.playing.delete(playing);try{source.disconnect();envelope.disconnect();}catch{}};
   source.start(start);source.stop(start+duration+.02);
   state.next=start+duration-(type==='rapid'?.02:.06);
   state.phase++;state.cycles++;
  }
 }
}
window.GrandParadeBreathLayer=BreathLayer;
})();

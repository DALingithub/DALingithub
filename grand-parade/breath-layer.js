/* The Grand Parade — recorded breathing layer.
   A = exhalation, B = inhalation. Direction comes from the score's input trend.
   This layer does NOT infer real breathing from LIG or PM measurements. */
(function(){
'use strict';
const ASSETS={
  exhale:'assets/breath/phase_A_stronger_airflow.mp3',
  inhale:'assets/breath/phase_B_lighter_airflow.mp3'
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
  this.enabled=true;this.ready=false;this.buffers={};this.nextByVoice=new WeakMap();this.loading=null;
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
   this.nextByVoice=new WeakMap();
   for(const voice of this.playing){
    const now=this.ctx.currentTime;
    voice.gain.cancelScheduledValues(now);
    voice.gain.setValueAtTime(Math.max(0,voice.gain.value),now);
    voice.gain.linearRampToValueAtTime(0,now+.08);
   }
  }
 }
 reset(){this.states.clear();}
 schedule(when,voice,cue){
  if(!this.ready||!this.enabled||!voice.bus||when<(this.nextByVoice.get(voice)??0))return;
  const type=cue.sample;
  const buffer=this.buffers[type],source=this.ctx.createBufferSource();
  source.buffer=buffer;
  source.playbackRate.value=.96+(hash(voice.id)%70)/1000;
  const duration=buffer.duration/source.playbackRate.value;
  const end=when+duration;
  const envelope=this.ctx.createGain();
  const lowpass=this.ctx.createBiquadFilter();
  lowpass.type='lowpass';
  lowpass.frequency.value=920+cue.strength*700;
  const amplitude=(type==='inhale' ? .20 : .085)*(.68+.32*clamp(cue.strength,0,1));
  envelope.gain.setValueAtTime(0,when);
  envelope.gain.linearRampToValueAtTime(amplitude,when+Math.min(.24,duration*.31));
  envelope.gain.setValueAtTime(amplitude,end-duration*.35);
  envelope.gain.linearRampToValueAtTime(0,end);
  source.connect(lowpass);lowpass.connect(envelope);envelope.connect(voice.bus);
  const playing={source,gain:envelope.gain};
  this.playing.add(playing);
  source.onended=()=>{
   this.playing.delete(playing);
   source.disconnect();lowpass.disconnect();envelope.disconnect();
  };
  source.start(when);source.stop(end+.02);
  this.nextByVoice.set(voice,end+.32+(hash(voice.id)%250)/1000);
 }
}
window.GrandParadeBreathLayer=BreathLayer;
})();

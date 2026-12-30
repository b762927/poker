'use strict';
// Downmix mono input to 40 ms frames at 16 kHz. No recording or file storage.
class MicFrames extends AudioWorkletProcessor {
  constructor(){
    super();
    this.phase=this.sum=this.count=this.index=0;
    this.frame=new Int16Array(640);
  }
  process(inputs){
    const input=inputs[0]?.[0];
    if(!input)return true;
    for(const sample of input){
      this.sum+=sample;
      this.count++;
      this.phase+=16000;
      if(this.phase<sampleRate)continue;
      this.phase-=sampleRate;
      this.frame[this.index++]=Math.max(-32768,Math.min(32767,32767*this.sum/this.count));
      this.sum=this.count=0;
      if(this.index===640){
        this.port.postMessage(this.frame.buffer,[this.frame.buffer]);
        this.frame=new Int16Array(640);
        this.index=0;
      }
    }
    return true;
  }
}
registerProcessor('mic-frames',MicFrames);

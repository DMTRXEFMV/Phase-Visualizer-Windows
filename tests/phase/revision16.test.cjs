/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const NP=require('../../src/shared/nowplaying.js');
test('Track change: null durations inherit the selected speed, not zero',()=>{
 for(const speed of Object.keys(NP.SPEEDS)){
  const explicit={mode:'onChange',speed,...{animDuration:NP.SPEEDS[speed].anim,holdSeconds:NP.SPEEDS[speed].hold}};
  for(const age of [0,.1,.5,1,2,4,7,8,10])assert.deepEqual(NP.envelope(age,{mode:'onChange',speed,animDuration:null,holdSeconds:null}),NP.envelope(age,explicit),`${speed} at ${age}`);
 }
});
test('Track change preserves explicit zero hold and always-visible mode',()=>{
 assert.equal(NP.envelope(1,{mode:'onChange',speed:'slow',animDuration:.2,holdSeconds:0}).alpha,0);
 assert.equal(NP.envelope(20,{mode:'always',holdSeconds:null}).alpha,1);
});

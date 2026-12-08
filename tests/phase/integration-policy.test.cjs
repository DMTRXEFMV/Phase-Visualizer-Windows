/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Only new Phase-authored policies execute. Imported media/actions remain static data.
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const config=require('../../src/shared/phase-config-policy.js');
const network=require('../../src/main/renderer-network-policy.js');
const {badOutPath}=require('../../src/main/export-path-policy.js');
test('strip removed services/tokens from root, scenes and layer overrides without changing shader data',()=>{
 const before={mcp:{enabled:true},stream:{remoteToken:'secret'},audio:{sensitivity:2},milkdrop:{source:'u=sin(t);'},scenes:[{name:'Keep',data:{openrgb:{enabled:true},custom:{shader:'MCP is only a name'}}}],layers:[{type:'milkdrop',settings:{oscOut:{host:'remote'},milkdrop:{seed:42}}}]};
 const original=structuredClone(before),out=config.strip(before);
 assert.equal(out.mcp,undefined);assert.equal(out.stream,undefined);assert.equal(out.scenes[0].data.openrgb,undefined);assert.equal(out.layers[0].settings.oscOut,undefined);
 assert.equal(out.milkdrop.source,'u=sin(t);');assert.equal(out.scenes[0].name,'Keep');assert.equal(out.scenes[0].data.custom.shader,'MCP is only a name');assert.equal(out.layers[0].settings.milkdrop.seed,42);
 assert.deepEqual(before,original);
});
test('reject malformed config and excessive scene nesting',()=>{
 for(const value of [[],true,'text',12]) assert.throws(()=>config.strip(value),TypeError);
 let value={};for(let i=0;i<34;i++)value={scenes:[{data:value}]};
 assert.throws(()=>config.strip(value),TypeError);
});
test('strip prototype keys while retaining visual settings',()=>{
 const out=config.strip(JSON.parse('{"__proto__":{"polluted":true},"constructor":{},"background":{"type":"gradient"}}'));
 assert.equal(Object.hasOwn(out,'__proto__'),false);assert.equal(Object.hasOwn(out,'constructor'),false);assert.equal(out.background.type,'gradient');assert.equal({}.polluted,undefined);
});
for(const url of ['https://example.com','http://127.0.0.1:1234','ws://localhost','wss://example.com','ftp://example.com/a','file://server/share/a','javascript:alert(1)','invalid'])test('renderer blocks '+url,()=>assert.equal(network.isLocalRequest(url),false));
for(const url of ['file:///C:/Phase/index.html','sv-media://local/video','sv-logo://local/id','sv-thumb://local/id','blob:file:///id','data:image/png;base64,AAAA'])test('renderer keeps local resource '+url,()=>assert.equal(network.isLocalRequest(url),true));
test('session guard registers once and rejects remote requests',()=>{
 let handler,calls=0;const session={webRequest:{onBeforeRequest(h){calls++;handler=h;}}};
 network.installOnSession(session);network.installOnSession(session);assert.equal(calls,1);
 handler({url:'https://example.com'},result=>assert.deepEqual(result,{cancel:true}));
 handler({url:'sv-media://local/video'},result=>assert.deepEqual(result,{cancel:false}));
});
for(const value of ['https://host/out.mp4','\\\\server\\share\\out.mp4','C:\\out.mp4:payload','C:\\tmp\\..\\out.mp4','C:\\tmp\\NUL.mp4','C:\\tmp\\bad.\\out.mp4','C:\\tmp\\a.exe'])test('export path rejects '+value,()=>assert.ok(badOutPath(value,['mp4'])));
test('export path keeps normal Unicode local Windows files',()=>assert.equal(badOutPath('C:\\Видео\\Сцена.mp4',['mp4']),''));
test('static source graph keeps required local paths and has no removed network services',()=>{
 const {inspect}=require('../../scripts/phase-integration-check.cjs');
 const result=inspect(path.resolve(__dirname,'../..'));assert.deepEqual(result.failures,[]);assert.equal(result.retainedLocalFunctions,7);
});

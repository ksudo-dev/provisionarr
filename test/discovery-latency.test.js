const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
const code=source.slice(source.indexOf('async function collectTmdbDiscover('),source.indexOf('async function discoveryOptions('));

test('home starts independent movie and TV catalogs together after ownership checks',async()=>{
  const started=[],releases=[];
  const context=vm.createContext({Promise,Set,Date,Number,String,Math,
    runtimeSettings:{discoveryLimit:12},services:{radarr:{library:'movies'},sonarr:{library:'series'}},
    embyLibrary:async()=>({connected:true,items:[]}),api:async()=>({status:200,data:[]}),
    mapMedia:item=>item,createOwnedMatcher:()=>()=>false,embyInspiredRecommendations:async()=>({items:[]}),
    unavailableDiscoveryCatalog:message=>({status:'unavailable',message,rails:{}}),
    discoveryCards:()=>[],mediaType:item=>item.kind,mediaCard:item=>item,traktDiscovery:{configured:()=>false},
    tmdbDiscovery:{catalog:async({type})=>{started.push(type);await new Promise(resolve=>releases.push(resolve));return {status:'ready',rails:{},errors:{}};}}
  });
  vm.runInContext(code,context);
  const pending=vm.runInContext('collectTmdbDiscover({preferences:{}},{region:"US"})',context);
  await new Promise(resolve=>setImmediate(resolve));
  try{assert.deepEqual(started,['movie','series']);}finally{for(const release of releases)release();}
  const result=await pending;
  assert.equal(result.libraryChecked,true);assert.equal(result.movies.status,'empty');assert.equal(result.tv.status,'empty');
});

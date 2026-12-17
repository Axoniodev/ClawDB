#!/bin/bash
# Requires local images from the regular build. No registry calls.
set -euo pipefail
project=ax-offline-$(openssl rand -hex 4)
export DB_PASSWORD=$(openssl rand -hex 32)
export PORT=$((28000+RANDOM%2000))
dc(){ docker compose -p "$project" -f compose.yaml -f offline.yaml "$@"; }
for service in api migrate; do
 image=$(docker compose images -q "$service" | head -1)
 docker tag "$image" "$project-$service"
done
dc up --pull never --no-build -d --wait
password=$(openssl rand -hex 24)
printf '%s' "$password" | dc exec -T api node server.cjs bootstrap offline@example.test
if printf '%s' "$password" | dc exec -T api node server.cjs bootstrap again@example.test; then exit 1; fi
dc exec -T -e PASSWORD="$password" api node - <<'JS'
const assert=require('node:assert/strict')
async function test(){
 await assert.rejects(fetch('https://192.0.2.1',{signal:AbortSignal.timeout(3000)}),e=>e.cause?.code==='ENETUNREACH')
 const host='http://web:8080'
 for(const page of ['/','/app.js','/style.css','/ready'])assert.equal((await fetch(host+page)).status,200)
 let token=''
 async function call(path,body){
 const r=await fetch(host+'/api/v1/'+path,{method:body?'POST':'GET',body:JSON.stringify(body),headers:{'Content-Type':'application/json',Authorization:'Bearer '+token}})
 assert(r.ok,path+' '+r.status)
 return r.json()
 }
 token=(await call('login',{email:'offline@example.test',password:process.env.PASSWORD})).token
 const {id}=await call('workspaces',{name:'Disconnected'})
 const base='workspaces/'+id+'/'
 token=(await call(base+'keys',{type:'Agent',name:'Agent',scope:'lab',action:'create'})).token
 const t=new Date().toISOString()
 const r=await call(base+'memory/records',{scope:'lab',key:'example',kind:'semantic',content:'green',evidence:[{source:'fixture',observedAt:t}],validFrom:t,embedding:[1,0],embeddingModel:'fixture'})
 assert.equal((await call(base+'memory/records/'+r.id+'?scope=lab')).record.content,'green')
 for(const q of [{query:'green'},{embedding:[1,0],embeddingModel:'fixture'}]){
 const result=await call(base+'memory/retrieve',{scope:'lab',...q})
 assert.equal(result.hits[0].id,r.id)
 }
 console.log('Disconnected sign-in, dashboard assets, record lookup, lexical and vector retrieval passed')
}
test().catch(e=>{console.error(e.message);process.exitCode=1})
JS
dc down

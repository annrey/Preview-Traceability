import http from 'node:http';
import {readFileSync} from 'node:fs';
import {receipt} from './receipt.mjs';
const page=readFileSync(new URL('./space.html',import.meta.url));
const a=receipt('A',false), b=receipt('B',false);
const data=Buffer.from(JSON.stringify({A:a,B:b,other:receipt('B',false,'east-gate-outage'),
  candidates:[{...b,run:'outage-archive'},a,b],sha:a.sha}));
const browserModule=readFileSync(new URL('./evidence.mjs',import.meta.url));
const server=http.createServer((req,res)=>{
  if(!/^127\.0\.0\.1:\d+$/.test(req.headers.host??'') || req.method!=='GET'){res.writeHead(403).end();return}
  const path=req.url;
  if(path==='/evidence.mjs'){
    res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'}).end(browserModule);
  }else if(path==='/' || path==='/receipt.json'){
    res.writeHead(200,{'Content-Type':path==='/'?'text/html; charset=utf-8':'application/json','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"}).end(path==='/'?page:data);
  }else res.writeHead(404).end();
});
server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));

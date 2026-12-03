import http from 'node:http';
import {readFileSync} from 'node:fs';
import {receipt} from './receipt.mjs';
const page=readFileSync(new URL('./space.html',import.meta.url));
const data=Buffer.from(JSON.stringify({ A:receipt('A',false), B:receipt('B',false), other:receipt('B',false,'east-gate-outage') }));
const server=http.createServer((req,res)=>{
  if(!/^127\.0\.0\.1:\d+$/.test(req.headers.host??'') || req.method!=='GET'){res.writeHead(403).end();return}
  const path=req.url;
  if(path==='/' || path==='/receipt.json'){
    res.writeHead(200,{'Content-Type':path==='/'?'text/html; charset=utf-8':'application/json','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"}).end(path==='/'?page:data);
  }else res.writeHead(404).end();
});
server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));

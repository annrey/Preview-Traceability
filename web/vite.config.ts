import { defineConfig, type Connect, type Plugin } from 'vite';
import { readFileSync } from 'node:fs';

const demoJson=readFileSync(new URL('../examples/demo.bundle.json',import.meta.url));
const serveDemoBundle:Connect.NextHandleFunction=(_req,res)=>{
  res.setHeader('Content-Type','application/json');
  res.setHeader('X-Preview-Mode','assembly-demo');
  res.end(demoJson);
};
const standaloneDemo:Plugin={
  name:'standalone-assembly-demo',
  configureServer(server){server.middlewares.use('/api/bundle',serveDemoBundle);},
  configurePreviewServer(server){server.middlewares.use('/api/bundle',serveDemoBundle);},
};
export default defineConfig({plugins:[standaloneDemo],server:{host:'127.0.0.1',fs:{allow:['..']}},preview:{host:'127.0.0.1'},build:{target:'es2022'}});

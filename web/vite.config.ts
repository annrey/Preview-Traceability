import { defineConfig, type Plugin } from 'vite';
const noLocalApi: Plugin = {
  name: 'static-demo-api-status',
  configureServer(server) {server.middlewares.use('/api/bundle', (_req, res) => {res.statusCode=404;res.end('No API in Vite demo');});},
  configurePreviewServer(server) {server.middlewares.use('/api/bundle', (_req, res) => {res.statusCode=404;res.end('No API in Vite preview');});},
};
export default defineConfig({plugins:[noLocalApi],server:{host:'127.0.0.1',fs:{allow:['..']}},preview:{host:'127.0.0.1'},build:{target:'es2022'}});

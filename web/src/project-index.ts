import type {Node} from './graph';

type Item = Pick<Node,'id'|'label'|'kind'|'source'|'contextLabel'>;
type ProjectIndex = {schemaVersion:1;snapshotId:string;query:string;total:number;items:Item[]};

export async function loadProjectIndex(snapshotId:string, query:string, signal:AbortSignal, bundleDigest?:string):Promise<ProjectIndex>{
  const params=new URLSearchParams({snapshot:snapshotId});
  if(query)params.set('q',query);
  if(bundleDigest)params.set('bundle',bundleDigest);
  const response=await fetch('/api/project-index?'+params,{headers:{Accept:'application/json'},signal});
  const contentType=response.headers.get('Content-Type')||'';
  if(!contentType.includes('application/json')){
    if(response.status===404||response.status===405||contentType.includes('text/html'))
      throw new Error('Project Map requires the local Rust server. Start it with cargo run --locked.');
    throw new Error('Project index returned an unexpected response (HTTP '+response.status+').');
  }
  const data=await response.json();
  if(!response.ok){
    throw new Error(typeof data?.error?.code==='string'&&typeof data?.error?.message==='string'
      ? data.error.message : 'Project index unavailable (HTTP '+response.status+').');
  }
  if(data?.schemaVersion!==1||data.snapshotId!==snapshotId||typeof data.query!=='string'||
    !Array.isArray(data.items)||!Number.isSafeInteger(data.total)||data.total<data.items.length||
    !data.items.every((item:Item)=>item&&typeof item.id==='string'&&typeof item.label==='string'&&
      typeof item.kind==='string'&&(item.source===undefined||typeof item.source==='string')))
    throw new Error('Project index response does not match this snapshot.');
  return data;
}

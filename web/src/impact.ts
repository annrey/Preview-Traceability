import type {Node} from './graph';

type Dependent = Pick<Node,'id'|'label'|'kind'> & {hops:number};
type Impact = {schemaVersion:1;snapshotId:string;objectId:string;total:number;maxHops:3;items:Dependent[]};

export async function loadImpact(snapshotId:string,objectId:string,signal:AbortSignal):Promise<Impact>{
  const params=new URLSearchParams({snapshot:snapshotId,object:objectId});
  const response=await fetch('/api/impact?'+params,{headers:{Accept:'application/json'},signal});
  const contentType=response.headers.get('Content-Type')||'';
  if(!contentType.includes('application/json')){
    if(response.status===404||response.status===405||contentType.includes('text/html'))
      throw new Error('Find dependents requires the local Rust server. Start it with cargo run --locked.');
    throw new Error('Dependency lookup unavailable (HTTP '+response.status+').');
  }
  const data=await response.json();
  if(!response.ok){
    throw new Error(typeof data?.error?.code==='string'&&typeof data?.error?.message==='string'
      ? data.error.message : 'Dependency lookup unavailable (HTTP '+response.status+').');
  }
  if(data?.schemaVersion!==1||data.snapshotId!==snapshotId||data.objectId!==objectId||data.maxHops!==3||
    !Array.isArray(data.items)||data.items.length>50||!Number.isSafeInteger(data.total)||data.total<data.items.length||
    !data.items.every((item:Dependent)=>item&&typeof item.id==='string'&&item.id!==objectId&&
      typeof item.label==='string'&&typeof item.kind==='string'&&Number.isInteger(item.hops)&&item.hops>=1&&item.hops<=data.maxHops))
    throw new Error('Dependency response does not match this snapshot and object.');
  return data;
}

import type {Node} from './graph';

type Dependent = Pick<Node,'id'|'label'|'kind'> & {hops:number};
type Impact = {schemaVersion:1;snapshotId:string;objectId:string;total:number;maxHops:number;items:Dependent[];candidates:Dependent[];candidatesTotal:number};

export async function loadImpact(snapshotId:string,objectId:string,signal:AbortSignal,bundleDigest?:string):Promise<Impact>{
  const params=new URLSearchParams({snapshot:snapshotId,object:objectId});
  if(bundleDigest)params.set('bundle',bundleDigest);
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
  const validItem=(item:Dependent|unknown,excludeSelf=true):item is Dependent =>
    !!item&&typeof (item as Dependent).id==='string'&&(!excludeSelf||(item as Dependent).id!==objectId)&&
    typeof (item as Dependent).label==='string'&&typeof (item as Dependent).kind==='string'&&
    Number.isInteger((item as Dependent).hops)&&(item as Dependent).hops>=1&&(item as Dependent).hops<=data.maxHops;
  // Candidates list unconfirmed links off the confirmed dependents —
  // same shape, reported separately, never counted in `total`.
  const candidates=data.candidates===undefined?[]:data.candidates;
  const candidatesTotal=data.candidatesTotal===undefined?(Array.isArray(candidates)?candidates.length:undefined):data.candidatesTotal;
  // Sanity bounds, not the contract's current limits: Rust owns the real caps
  // (MAX_HOPS/MAX_ITEMS in src/impact.rs); these only reject malformed payloads.
  if(data?.schemaVersion!==1||data.snapshotId!==snapshotId||data.objectId!==objectId||
    !Number.isSafeInteger(data.maxHops)||data.maxHops<1||data.maxHops>32||
    !Array.isArray(data.items)||data.items.length>1024||!Number.isSafeInteger(data.total)||data.total<data.items.length||
    !data.items.every((item:Dependent)=>validItem(item))||
    !Array.isArray(candidates)||candidates.length>1024||!candidates.every((item:Dependent)=>validItem(item))||
    !Number.isSafeInteger(candidatesTotal)||(candidatesTotal as number)<candidates.length)
    throw new Error('Dependency response does not match this snapshot and object.');
  return {...data,candidates,candidatesTotal:candidatesTotal as number};
}

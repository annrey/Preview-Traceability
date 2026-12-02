import { edgeState, isUnconfirmedEdge, neighborhood, type Edge, type GraphFilter, type Node, type Version } from './graph.ts';

export type PathResult = {schemaVersion:1;snapshotId:string;fromId:string;toId:string;maxHops:number;relation:'calls';status:'found'|'no_path'|'inferred_only';nodes:Node[];edges:Edge[];gaps:{kind:string;nodeId?:string}[]};
export const sameEdge = (a:Edge,b:Edge) => a.from===b.from && a.to===b.to && a.type===b.type && edgeState(a)===edgeState(b);

export async function loadPath(snapshotId:string,fromId:string,toId:string,signal:AbortSignal,bundleDigest?:string,maxHops=1):Promise<PathResult> {
  const params=new URLSearchParams({snapshot:snapshotId,from:fromId,to:toId});
  if(maxHops!==1)params.set('maxHops',String(maxHops));
  if(bundleDigest)params.set('bundle',bundleDigest);
  const response=await fetch('/api/path?'+params,{headers:{Accept:'application/json'},signal});
  if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('Path lookup requires the local Rust server.');
  const data=await response.json();
  if(!response.ok) throw new Error(typeof data?.error?.code==='string' ? data.error.code : 'Path lookup failed.');
  if(data?.schemaVersion!==1||data.snapshotId!==snapshotId||data.fromId!==fromId||data.toId!==toId||data.maxHops!==maxHops||data.relation!=='calls'||
    !['found','no_path','inferred_only'].includes(data.status)||!Array.isArray(data.nodes)||!Array.isArray(data.edges)||!Array.isArray(data.gaps)||
    (data.status==='found' ? !isDeclaredPath(data, fromId, toId, maxHops) : data.nodes.length!==0||data.edges.length!==0))
    throw new Error('Path response does not match this query.');
  return data;
}

function isDeclaredPath(result: PathResult, from: string, to: string, maxHops: number): boolean {
  const { nodes, edges } = result;
  return edges.length >= 1 && edges.length <= maxHops &&
    nodes.length === edges.length + 1 && nodes[0]?.id === from && nodes.at(-1)?.id === to &&
    nodes.every(node => typeof node?.id === 'string') && new Set(nodes.map(node => node.id)).size === nodes.length &&
    edges.every((edge, index) => edge?.from === nodes[index].id && edge?.to === nodes[index+1].id &&
      edge.type === 'calls' && !isUnconfirmedEdge(edge));
}

// One state update drives whichever view is mounted. The newest
// submission wins: stale responses are dropped, and `apply` runs once
// per accepted result — callers re-render the current view from there.
export function createPathQuery(
  load:(snapshot:string,from:string,to:string,signal:AbortSignal)=>Promise<PathResult>,
  apply:(result:PathResult)=>void,
){
  let ticket=0, request:AbortController|undefined;
  return {
    submit(snapshot:string,from:string,to:string){
      const id=++ticket;
      request?.abort();
      request=new AbortController();
      return load(snapshot,from,to,request.signal).then(result=>{
        if(id===ticket)apply(result);
        return result;
      }).catch(error=>{
        if(id!==ticket){
          const staleError=new Error('Path query superseded.',{cause:error});
          staleError.name='AbortError';
          throw staleError;
        }
        throw error;
      });
    },
    invalidate(){ticket++;request?.abort();request=undefined;},
  };
}

// Both renderers use this projection, including a path otherwise hidden by neighborhood limits.
export function pathGraph(version:Version, selected:string, filter:GraphFilter, result:PathResult|null) {
  const graph=neighborhood(version,selected,filter);
  const active=result?.status==='found'&&result.snapshotId===version.id&&result.fromId===selected?result:null;
  const pathNodes=new Set<string>(), pathEdges:Edge[]=[];
  if(active){
    const nodesById = new Map(version.nodes.map(node => [node.id, node]));
    const edges = active.edges.map(edge => version.edges.find(candidate => sameEdge(candidate, edge)));
    if (edges.every((edge): edge is Edge => !!edge) && active.nodes.every(node => nodesById.has(node.id))) {
      for (const { id } of active.nodes) {
        pathNodes.add(id);
        if (!graph.nodes.some(node => node.id === id)) graph.nodes.push(nodesById.get(id)!);
      }
      for (const edge of edges) {
        pathEdges.push(edge);
        if (!graph.edges.some(candidate => sameEdge(candidate, edge))) graph.edges.push(edge);
      }
    }
  }
  return {...graph,pathNodes,pathEdges};
}

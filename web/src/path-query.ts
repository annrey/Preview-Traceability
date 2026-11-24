import { edgeState, isUnconfirmedEdge, neighborhood, type Edge, type GraphFilter, type Node, type Version } from './graph.ts';

export type PathResult = {schemaVersion:1;snapshotId:string;fromId:string;toId:string;maxHops:1;relation:'calls';status:'found'|'no_path'|'inferred_only';nodes:Node[];edges:Edge[];gaps:{kind:string;nodeId?:string}[]};
export const sameEdge = (a:Edge,b:Edge) => a.from===b.from && a.to===b.to && a.type===b.type && edgeState(a)===edgeState(b);

export async function loadPath(snapshotId:string,fromId:string,toId:string,signal:AbortSignal):Promise<PathResult> {
  const response=await fetch('/api/path?'+new URLSearchParams({snapshot:snapshotId,from:fromId,to:toId}),{headers:{Accept:'application/json'},signal});
  if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('Path lookup requires the local Rust server.');
  const data=await response.json();
  if(!response.ok) throw new Error(typeof data?.error?.code==='string' ? data.error.code : 'Path lookup failed.');
  if(data?.schemaVersion!==1||data.snapshotId!==snapshotId||data.fromId!==fromId||data.toId!==toId||data.maxHops!==1||data.relation!=='calls'||
    !['found','no_path','inferred_only'].includes(data.status)||!Array.isArray(data.nodes)||!Array.isArray(data.edges)||!Array.isArray(data.gaps)||
    (data.status==='found' ? data.nodes.length!==2||data.nodes[0]?.id!==fromId||data.nodes[1]?.id!==toId||data.edges.length!==1||
      data.edges[0]?.from!==fromId||data.edges[0]?.to!==toId||data.edges[0]?.type!=='calls'||isUnconfirmedEdge(data.edges[0]) : data.nodes.length!==0||data.edges.length!==0))
    throw new Error('Path response does not match this query.');
  return data;
}

// Both renderers use this projection, including a path otherwise hidden by neighborhood limits.
export function pathGraph(version:Version, selected:string, filter:GraphFilter, result:PathResult|null) {
  const graph=neighborhood(version,selected,filter);
  const active=result?.status==='found'&&result.snapshotId===version.id&&result.fromId===selected?result:null;
  const pathNodes=new Set<string>(), pathEdges:Edge[]=[];
  if(active){
    const edge=version.edges.find(e=>sameEdge(e,active.edges[0]));
    const a=version.nodes.find(n=>n.id===active.fromId),b=version.nodes.find(n=>n.id===active.toId);
    if(edge&&a&&b){
      for(const node of [a,b]) {pathNodes.add(node.id);if(!graph.nodes.some(n=>n.id===node.id))graph.nodes.push(node);}
      pathEdges.push(edge);
      if(!graph.edges.some(e=>sameEdge(e,edge)))graph.edges.push(edge);
    }
  }
  return {...graph,pathNodes,pathEdges};
}

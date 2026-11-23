export type Cell = readonly [x:number,y:number];
export type Candidate = {id:string;cells:readonly Cell[]};
export type Observation = {
  candidate:Candidate;
  result:'overlap'|'no-edge-contact'|'placed';
  overlaps:readonly Cell[];
};
export type AssemblyRun = {
  id:string;
  snapshot:string;
  core:readonly Cell[];
  installed?:Candidate;
  occupied:readonly Cell[];
  observations:readonly Observation[];
};

export const fixtureCore:readonly Cell[]=[[0,0]];
export const fixtureCandidates:readonly Candidate[]=[
  {id:'A',cells:[[0,0],[1,0]]},
  {id:'B',cells:[[1,0],[2,0]]},
];

const cellKey=([x,y]:Cell)=>`${x},${y}`;

export function assemble(id:string,snapshot:string,core=fixtureCore,candidates=fixtureCandidates):AssemblyRun{
  const coreCells=new Set(core.map(cellKey));
  const observations:Observation[]=[];
  for(const candidate of candidates){
    const overlaps=candidate.cells.filter(cell=>coreCells.has(cellKey(cell)));
    if(overlaps.length){
      observations.push({candidate,result:'overlap',overlaps});
      continue;
    }
    const touches=candidate.cells.some(([x,y])=>
      [[x-1,y],[x+1,y],[x,y-1],[x,y+1]].some(([nx,ny])=>coreCells.has(cellKey([nx,ny]))),
    );
    if(!touches){
      observations.push({candidate,result:'no-edge-contact',overlaps:[]});
      continue;
    }
    observations.push({candidate,result:'placed',overlaps:[]});
    return {id,snapshot,core,installed:candidate,occupied:[...core,...candidate.cells],observations};
  }
  return {id,snapshot,core,occupied:[...core],observations};
}

const assemblyNodeIds=[
  'target:hero','target:cta','target:flow-review',
  'component:assembly-panel','service:placement','data:assembly-layout',
];

export function isAssemblySnapshot(previewMode:string|null,snapshot:{id:string;nodes:readonly {id:string}[]}):boolean{
  if(previewMode!=='assembly-demo'||snapshot.id!=='v2')return false;
  const nodeIds=new Set(snapshot.nodes.map(node=>node.id));
  return assemblyNodeIds.every(id=>nodeIds.has(id));
}

// Resolves a rendered Mermaid `g.node` element to its target index. Mermaid
// encodes the declaration index in the element's internal id
// (`flowchart-n<index>-…`); that format can change on upgrade, so fall back to
// the rendered label text instead of leaving the node silently unbound.
export function mermaidTargetIndex(
  elId:string,
  elText:string|null|undefined,
  renderedLabels:readonly string[],
):number|null{
  const m=elId.match(/flowchart-n(\d+)-/);
  if(m){
    const i=+m[1];
    if(i<renderedLabels.length)return i;
  }
  const text=(elText??'').trim();
  if(!text)return null;
  const i=renderedLabels.findIndex(l=>l.trim()===text);
  // A shared label cannot disambiguate which target this node is — staying
  // unbound is safer than misrouting selection to the first match.
  if(i<0||renderedLabels.some((l,j)=>j!==i&&l.trim()===text))return null;
  return i;
}

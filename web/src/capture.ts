import type {Node} from './graph';

export type Region = {x:number;y:number;width:number;height:number};
type Box = Region & {nodeId:string};
type Capture = {imageSrc:string;width:number;height:number;hotspots:Box[]};

const maxSide=4096;
const maxBase64=1_048_576;
const maxHotspots=1000;
const integer=(value:unknown,min:number,max:number):value is number=>
  typeof value==='number'&&Number.isInteger(value)&&value>=min&&value<=max;

export function readCapture(value:unknown,nodes:readonly Node[]):Capture|undefined{
  if(!value||typeof value!=='object')return;
  const {pngBase64,width,height,hotspots}=value as Record<string,unknown>;
  if(!integer(width,1,maxSide)||!integer(height,1,maxSide)||
    typeof pngBase64!=='string'||pngBase64.length<44||pngBase64.length>maxBase64||
    pngBase64.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}(?![\s\S])/.test(pngBase64)||
    !Array.isArray(hotspots)||hotspots.length>maxHotspots)return;
  // Read only the PNG signature and first IHDR. The browser decodes the actual raster.
  const header=Uint8Array.from(atob(pngBase64.slice(0,44)),char=>char.charCodeAt(0));
  const bytes=new DataView(header.buffer);
  if(header.length!==33||bytes.getUint32(0)!==0x89504e47||bytes.getUint32(4)!==0x0d0a1a0a||
    bytes.getUint32(8)!==13||bytes.getUint32(12)!==0x49484452||
    bytes.getUint32(16)!==width||bytes.getUint32(20)!==height)return;
  const known=new Set(nodes.filter(node=>node.kind==='target').map(node=>node.id));
  const valid:Box[]=[];
  for(const entry of hotspots){
    if(!entry||typeof entry!=='object')return;
    const {nodeId,x,y,width:w,height:h}=entry as Record<string,unknown>;
    if(typeof nodeId!=='string'||!known.delete(nodeId)||
      !integer(x,0,width-1)||!integer(y,0,height-1)||
      !integer(w,1,width-x)||!integer(h,1,height-y))return;
    valid.push({nodeId,x,y,width:w,height:h});
  }
  return {imageSrc:'data:image/png;base64,'+pngBase64,width,height,hotspots:valid};
}

export function hotspotPercent(box:Region,frame:Pick<Capture,'width'|'height'>){
  return {left:100*box.x/frame.width,top:100*box.y/frame.height,
    width:100*box.width/frame.width,height:100*box.height/frame.height};
}

// A pointer hit carries no hint about which region was meant, so every box
// containing the point is a candidate. Results are sorted by nodeId: the
// candidate list must not depend on the order rectangles were recorded in.
export function hitTestHotspots(x:number,y:number,hotspots:readonly Box[]):Box[]{
  return hotspots
    .filter(box=>x>=box.x&&x<box.x+box.width&&y>=box.y&&y<box.y+box.height)
    .sort((first,second)=>first.nodeId<second.nodeId?-1:first.nodeId>second.nodeId?1:0);
}

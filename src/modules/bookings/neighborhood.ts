// Datos Bahía, barrios oficiales (KML, 13/07/2022). Fuente y transformación en docs/IDENTIDAD_VISUAL.md.
import shapes from "./neighborhoods.json";

type Point=[number,number];
function contains(polygon:Point[],x:number,y:number){
  let inside=false;
  let [ax,ay]=polygon[polygon.length-1]!;
  for(const [bx,by] of polygon){
    if((ay>y)!==(by>y) && x<(bx-ax)*(y-ay)/(by-ay)+ax)inside=!inside;
    ax=bx;ay=by;
  }
  return inside;
}

export function locateArea(latitude:number,longitude:number){
  for(const [area,polygon] of shapes as [string,Point[]][]){
    if(contains(polygon,longitude,latitude))return area.startsWith("Centro ")?"Centro":area;
  }
  return null;
}

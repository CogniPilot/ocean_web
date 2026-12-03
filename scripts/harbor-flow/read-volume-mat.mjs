import {readFileSync} from 'node:fs';
export function matrices(path){
  const buffer=readFileSync(path),result=new Map();
  for(let offset=0;offset<buffer.length;){
    const rows=buffer.readInt32LE(offset+4),cols=buffer.readInt32LE(offset+8);
    const nameLength=buffer.readInt32LE(offset+16),start=offset+20+nameLength;
    const end=start+8*rows*cols;
    if(buffer.readInt32LE(offset)!==0||buffer.readInt32LE(offset+12)!==0||
        rows<1||cols<1||nameLength<2||end>buffer.length||buffer[start-1]!==0)
      throw Error('Invalid real MAT v4 record in '+path);
    const name=buffer.toString('ascii',offset+20,start-1);
    if(result.has(name))throw Error('Duplicate matrix '+name);
    result.set(name,{rows,cols,at:(r,c=0)=>{
      if(!Number.isInteger(r)||r<0||r>=rows||c<0||c>=cols)throw Error('Invalid '+name+' index');
      return buffer.readDoubleLE(start+8*(r+c*rows));
    }});
    offset=end;
  }
  return result;
}

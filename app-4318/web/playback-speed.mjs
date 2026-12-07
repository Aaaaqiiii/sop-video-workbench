export const minSpeed=0.25, maxSpeed=4;
export function validSpeed(value){
  return Number.isFinite(value) && value>=minSpeed && value<=maxSpeed && Math.abs(value*100-Math.round(value*100))<1e-8;
}


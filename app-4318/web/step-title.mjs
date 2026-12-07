export function defaultStep(index){
  const n=index+1,digits='零一二三四五六七八九';
  const number=n<10?digits[n]:(n>=20?digits[Math.floor(n/10)]:'')+'十'+(n%10?digits[n%10]:'');
  return '第'+number+'步';
}

export function clipTitle(clip,index){
  return {small:clip.stepCard.small??defaultStep(index),large:clip.stepCard.large??clip.name};
}

export function stepCards(clips=[]){
  return clips.flatMap((clip,index)=>clip.stepCard?[{...clipTitle(clip,index),type:'step',pageId:'step-'+clip.assetId,sourceMs:clip.startMs,durationMs:clip.stepCard.durationMs}]:[]);
}


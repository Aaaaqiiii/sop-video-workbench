export function magnifies(note){
  return note?.magnify ?? (note?.kind==='freezeZoom' || note?.kind==='zoomRange');
}

// A circle is square in display pixels. Normalized width and height depend on the video aspect.
export function circleBox(box,width,height){
  const d=Math.min(width,height,Math.max(box.w*width,box.h*height));
  const w=d/width,h=d/height;
  return {x:Math.max(0,Math.min(1-w,box.x+(box.w-w)/2)),y:Math.max(0,Math.min(1-h,box.y+(box.h-h)/2)),w,h};
}
export function insetRect(width,height,box,position){
  const max=Math.min(width,height);
  const d=Math.max(2,Math.min(Math.floor(max/2),Math.round(max*(position?.size??.42)/2))*2);
  const p=position??{x:box.x+box.w/2>.5?.04:.96,y:box.y+box.h/2>.5?.04:.96};
  return {x:Math.round((width-d)*p.x),y:Math.round((height-d)*p.y),w:d,h:d};
}
function disk(ctx,x,y,r){
  ctx.beginPath();ctx.arc(x,y,Math.max(0,r),0,2*Math.PI);
}
// The preview and MP4 renderer share the same inset geometry.
export function drawSelectedFrame(ctx,video,roi,compare,at){
  const w=video.videoWidth,h=video.videoHeight,stroke=Math.max(2,Math.round(Math.max(w,h)/320));
  roi=circleBox(roi,w,h);
  ctx.drawImage(video,0,0,w,h);
  ctx.strokeStyle='#f5222d';ctx.lineWidth=stroke;
  disk(ctx,(roi.x+roi.w/2)*w,(roi.y+roi.h/2)*h,(roi.w*w-stroke)/2);ctx.stroke();
  if(!compare)return;
  const r=insetRect(w,h,roi,at);
  ctx.save();ctx.shadowColor='#000a';ctx.shadowBlur=stroke*2;ctx.fillStyle='#f1eadb';disk(ctx,r.x+r.w/2,r.y+r.h/2,r.w/2);ctx.fill();ctx.restore();
  ctx.save();disk(ctx,r.x+r.w/2,r.y+r.h/2,r.w/2);ctx.clip();
  ctx.drawImage(video,roi.x*w,roi.y*h,roi.w*w,roi.h*h,r.x,r.y,r.w,r.h);
  ctx.strokeStyle='#f1eadb';disk(ctx,r.x+r.w/2,r.y+r.h/2,(r.w-stroke)/2);ctx.stroke();ctx.restore();
}

export function legacyInsetRect(width,height,box,position){
  // size is the fraction of the frame occupied along the inset's limiting axis.
  const scale=position?.size==null ? Math.min(.44/box.w,.42/box.h) : position.size/Math.max(box.w,box.h);
  const even=(length,limit)=>Math.max(2,Math.min(Math.floor(limit/2),Math.round(length/2))*2);
  const w=even(box.w*width*scale,width),h=even(box.h*height*scale,height);
  const pos=position ?? {x:box.x+box.w/2>.5?.04:.96,y:box.y+box.h/2>.5?.04:.96};
  return {x:Math.round((width-w)*pos.x),y:Math.round((height-h)*pos.y),w,h};
}

export function dragInset(width,height,box,initial,corner,dx,dy){
  const rect=insetRect(width,height,box,initial);
  let x=rect.x+dx,y=rect.y+dy,w=rect.w,h=rect.h,size=initial?.size;
  if(corner){
    const west=corner.endsWith('w'),north=corner.startsWith('n');
    const anchorX=west?rect.x+w:rect.x,anchorY=north?rect.y+h:rect.y;
    const fullW=Math.min(width,height),fullH=fullW;
    const availableW=west?anchorX:width-anchorX,availableH=north?anchorY:height-anchorY;
    // Project the pointer motion onto the diagonal so either axis can drive the resize.
    const target=((w+(west?-dx:dx))*fullW+(h+(north?-dy:dy))*fullH)/(fullW*fullW+fullH*fullH);
    size=Math.min(1,availableW/fullW,availableH/fullH,Math.max(.1,target));
    ({w,h}=insetRect(width,height,box,{x:0,y:0,size}));
    x=west?anchorX-w:anchorX;
    y=north?anchorY-h:anchorY;
  }
  const fraction=(offset,space)=>space>0?Math.max(0,Math.min(1,offset/space)):0;
  return {x:fraction(x,width-w),y:fraction(y,height-h),...(size==null?{}:{size})};
}
export function freezePanes(width,height){
  const scale=Math.max(width,height)/1280;
  const half=width/2;
  const margin=Math.max(0,Math.min(Math.round(12*scale),Math.floor((half-2)/2),Math.floor((height-2)/2)));
  return {half,paneWidth:half-2*margin,paneHeight:height-2*margin,lineWidth:Math.max(1,Math.round(4*scale))};
}

/* Gentle, explicit starting points for the streaming renderer. */
const recipe={
 bass:[25,-.3,950,.5,-18,1.8,24,150],
 kick:[26,.35,270,-.8,-13,2.1,20,110],
 snare:[75,.3,1700,.5,-14,2,16,120],
 hat:[230,-1,6500,-.55],
 toms:[45,.15,340,-.7,-15,1.8,20,150],
 keys:[68,-.4,300,-.6],
 piano:[58,-.3,310,-.55],
 wind:[75,0,1950,.45,-18,1.6,22,170],
 guitar:[72,-.3,250,-.65,-18,1.6,24,160],
 vox:[75,.25,280,-.5,-17,1.9,17,150]
};
const aliases={baixo:'bass',bumbo:'kick',caixa:'snare',chimbal:'hat',tom:'toms',tons:'toms',teclas:'keys',teclado:'keys',sopros:'wind',metais:'wind',guitarra:'guitar',voz:'vox',vocal:'vox',vocals:'vox'};
export function roleOf(name){
 const s=String(name).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/\.[^.]+$/,'').replace(/[_ -]mixed$/,'');
 const k=s.match(/(?:^|[_ -])([a-z]+)$/)?.[1],r=Object.hasOwn(aliases,k)?aliases[k]:k;
 return Object.hasOwn(recipe,r)?r:'';
}
export function channelSettings(name,values,mode){
 const muted=values?.mute===true,gain=Math.min(6,Math.max(-24,Number.isFinite(values?.gainDb)?values.gainDb:0));
 const p=mode==='balanced'?recipe[roleOf(name)]:null;
 if(!p)return {mute:muted,gainDb:gain};
 const [hz,vol,mid,db,threshold,ratio,attackMs,releaseMs]=p;
 const o={mute:muted,gainDb:gain+vol,filters:[{type:'highpass',hz},{type:'peak',hz:mid,db,q:.9}]};
 if(ratio)o.comp={threshold,ratio,attackMs,releaseMs,knee:8};
 return o;
}

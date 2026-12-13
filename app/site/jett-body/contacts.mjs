// A single dynamic batch for the visible actors. Evaluate only the two toe
// chains: a stationary NPC can animate without refreshing its world matrices.
export function createContacts(parent,names,T) {
  const toes=['L_Toe','R_Toe'].map(name=>names.indexOf(name));
  const point=new T.Vector3();
  let mesh,capacity=0,count=0,positions,weights;
  function allocate(n) {
    const geometry=new T.BufferGeometry();
    const dynamic=T.DynamicDrawUsage ?? 35048; // GL_DYNAMIC_DRAW
    positions=new T.BufferAttribute(new Float32Array(n*12),3).setUsage(dynamic);
    weights=new T.BufferAttribute(new Float32Array(n*4),1).setUsage(dynamic);
    const uv=new T.BufferAttribute(new Float32Array(n*8),2),indices=[];
    for (let i=0;i<n;i++) {
      const j=i*4;
      uv.array.set([-1,-1,1,-1,1,1,-1,1],i*8);
      indices.push(j,j+2,j+1,j,j+3,j+2);
    }
    geometry.setAttribute('position',positions);
    geometry.setAttribute('strength',weights);
    geometry.setAttribute('uv',uv);
    geometry.setIndex(indices);
    if (mesh) {
      positions.array.set(mesh.geometry.attributes.position.array);
      weights.array.set(mesh.geometry.attributes.strength.array);
      mesh.geometry.dispose();
      mesh.geometry=geometry;
    } else {
      const material=new T.ShaderMaterial({
        transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2,
        uniforms:{enabledScale:{value:1}},
        vertexShader:`
          attribute float strength;
          varying vec3 v;
          void main(){
            v=vec3(uv,strength);
            gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
          }`,
        fragmentShader:`
          uniform float enabledScale;
          varying vec3 v;
          void main(){
            float a=max(0.,1.-dot(v.xy,v.xy));
            gl_FragColor=vec4(.035,.045,.065,enabledScale*v.z*a*a);
          }`
      });
      mesh=new T.Mesh(geometry,material);
      mesh.name='Actor foot contacts';
      mesh.frustumCulled=false;
      mesh.raycast=()=>{};
      mesh.onBeforeRender=renderer=>{material.uniforms.enabledScale.value=Number(renderer.shadowMap.enabled);};
      parent.add(mesh);
    }
    capacity=n;
  }
  function spot(x,y,z,r,alpha) {
    if (count===capacity) allocate(Math.max(24,capacity*2));
    const i=count++*4;
    positions.setXYZ(i,x-r,y,z-r);
    positions.setXYZ(i+1,x+r,y,z-r);
    positions.setXYZ(i+2,x+r,y,z+r);
    positions.setXYZ(i+3,x-r,y,z+r);
    weights.array.fill(alpha,i,i+4);
  }
  return {
    begin(){count=0;},
    add(model,scale,actor){
      const phase=actor?.behavior?.airAnim?.phase;
      if (!model.skin || !actor || actor.grounded===false || phase===1 || phase===2 ||
          actor.razeMotion || actor.razeAnim || !(scale>0)) return;
      const p=model.root.position;
      const radius=scale;
      spot(p.x,p.y+.006,p.z,.47*radius,.19);
      for (const index of toes) {
        const toe=model.skin.bones[index];
        if (!toe) continue;
        point.copy(toe.position).multiplyScalar(.53);
        for (let b=toe.parent;b && b!==parent;b=b.parent) point.applyMatrix4(b.matrix);
        const fade=Math.min(1,1.52-6*(point.y-p.y)/radius);
        if (fade>0) spot(point.x,p.y+.006,point.z,.204*radius,.29*fade);
      }
    },
    end(){
      if (!mesh) return;
      mesh.visible=count>0;
      mesh.geometry.setDrawRange(0,count*6);
      if (count) positions.needsUpdate=weights.needsUpdate=true;
    },
    dispose(){
      if (!mesh) return;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh=null;
      capacity=count=0;
    }
  };
}

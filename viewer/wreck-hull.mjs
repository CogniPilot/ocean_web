import T from './vendor/three-browser.mjs';
import {GLTFLoader} from './vendor/gltf-loader.mjs';

export async function loadWreckHull(id, surface='survey') {
  const file = surface==='survey' ? 'dive.glb' : 'cfd-wall.glb';
  const {scene} = await new GLTFLoader().loadAsync(new URL('./assets/red-sea/'+id+'/'+file, import.meta.url).href);
  scene.rotation.x = Math.PI/2;
  scene.traverse(part => {
    if (!part.isMesh) return;
    if (!part.geometry.hasAttribute('normal')) part.geometry.computeVertexNormals();
    if (surface==='wall') {
      part.material.color.setHex(0x8aadae);
      part.material.roughness = 1;
    }
  });
  return scene;
}

export function hullMaterials(root) {
  const materials = new Set();
  root.traverse(part => { if (part.isMesh) for (const m of [].concat(part.material)) materials.add(m); });
  return materials;
}

export function setHullOpacity(materials, opacity) {
  for (const material of materials) {
    material.opacity = opacity;
    material.transparent = opacity<1;
    material.depthWrite = opacity===1;
    material.side = T.DoubleSide;
  }
}

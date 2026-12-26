import * as THREE from 'three';

// The player drives an original coupe. The traffic models remain separate.
export function createPlayerCar() {
  const root = new THREE.Group();
  const chassis = new THREE.Group();
  root.add(chassis);

  const paint = new THREE.MeshStandardMaterial({ color: '#ad2420', metalness: 0.32, roughness: 0.31 });
  const trim = new THREE.MeshStandardMaterial({ color: '#1b2029', roughness: 0.64 });
  const glass = new THREE.MeshStandardMaterial({ color: '#34465b', metalness: 0.42, roughness: 0.21 });
  const rubber = new THREE.MeshStandardMaterial({ color: '#25272c', roughness: 0.95 });
  const alloy = new THREE.MeshStandardMaterial({ color: '#a4b0be', metalness: 0.67, roughness: 0.36 });
  const headlamp = new THREE.MeshStandardMaterial({ color: '#def4ff', emissive: '#bcdbea', emissiveIntensity: 0.46 });
  const tail = new THREE.MeshStandardMaterial({ color: '#a40d20', emissive: '#ff1736', emissiveIntensity: 0.4 });
  const plate = new THREE.MeshStandardMaterial({ color: '#e9e7df', roughness: 0.75 });

  // Cross sections from rear to nose, with bevelled shoulders.
  function shell(sections, material) {
    const vertices = [];
    for (const [z, width, low, high] of sections) {
      vertices.push(-width * 0.86, low, z, -width, low + 0.12, z, -width * 0.91, high - 0.10, z,
        -width * 0.72, high, z, width * 0.72, high, z, width * 0.91, high - 0.10, z,
        width, low + 0.12, z, width * 0.86, low, z);
    }
    const indices = [];
    for (let i = 0; i < sections.length - 1; i++) {
      for (let j = 0; j < 8; j++) {
        const a = i * 8 + j;
        const b = i * 8 + (j + 1) % 8;
        indices.push(a, b + 8, b, a, a + 8, b + 8);
      }
    }
    const end = (sections.length - 1) * 8;
    for (let i = 1; i < 7; i++) indices.push(0, i, i + 1, end, end + i + 1, end + i);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    chassis.add(new THREE.Mesh(geometry, material));
  }

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  function box(parent, material, x, y, z, width, height, depth) {
    const mesh = new THREE.Mesh(unitBox, material);
    mesh.position.set(x, y, z);
    mesh.scale.set(width, height, depth);
    parent.add(mesh);
    return mesh;
  }

  shell([[-2.10, 0.84, 0.37, 0.79], [-1.57, 0.99, 0.33, 0.89],
    [-0.70, 0.94, 0.36, 0.9], [0.68, 0.91, 0.36, 0.83],
    [1.52, 0.94, 0.37, 0.79], [2.04, 0.81, 0.41, 0.67]], paint);
  shell([[-1.26, 0.77, 0.78, 0.91], [-0.45, 0.69, 0.80, 1.38],
    [0.44, 0.65, 0.77, 1.31], [1.11, 0.73, 0.70, 0.83]], glass);
  box(chassis, paint, 0, 1.356, -0.04, 0.98, 0.10, 0.79).rotation.x = -0.07;
  box(chassis, trim, 0, 0.41, 2.05, 1.30, 0.17, 0.12);
  box(chassis, trim, 0, 0.39, -2.10, 1.46, 0.18, 0.1);
  box(chassis, plate, 0, 0.54, -2.16, 0.37, 0.125, 0.025);
  box(chassis, paint, 0, 0.91, -1.87, 1.52, 0.09, 0.24);

  const tireGeometry = new THREE.CylinderGeometry(0.34, 0.34, 0.25, 24).rotateZ(Math.PI / 2);
  const rimGeometry = new THREE.CylinderGeometry(0.225, 0.225, 0.266, 18).rotateZ(Math.PI / 2);
  const wheels = [];
  for (const side of [-1, 1]) {
    box(chassis, headlamp, side * 0.59, 0.656, 2.022, 0.42, 0.085, 0.045);
    box(chassis, tail, side * 0.59, 0.71, -2.103, 0.45, 0.096, 0.045);
    box(chassis, trim, side * 0.79, 1.01, 0.61, 0.25, 0.100, 0.19);
    box(chassis, trim, side * 0.88, 0.37, 0.02, 0.13, 0.14, 1.75);
    for (const z of [-1.31, 1.27]) {
      const pivot = new THREE.Group();
      const wheel = new THREE.Group();
      pivot.position.set(side * 0.89, 0.34, z);
      wheel.add(new THREE.Mesh(tireGeometry, rubber), new THREE.Mesh(rimGeometry, alloy));
      for (let spoke = 0; spoke < 5; spoke++) {
        const angle = spoke * Math.PI * 2 / 5;
        const slot = box(wheel, trim, side * 0.135, Math.cos(angle) * 0.10, Math.sin(angle) * 0.10,
          0.006, 0.135, 0.031);
        slot.rotation.x = angle;
      }
      pivot.add(wheel);
      root.add(pivot);
      wheels.push({ pivot, wheel, front: z > 0 });
    }
  }

  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(3.5, 5.5).rotateX(-Math.PI / 2),
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      fragmentShader: 'varying vec2 vUv; void main(){float a=1.0-smoothstep(0.12,0.5,length(vUv-0.5));gl_FragColor=vec4(0.014,0.018,0.023,a*0.55);}',
    }));
  shadow.position.y = 0.03;
  root.add(shadow);
  root.visible = false;

  return {
    root,
    update(pose, braking) {
      root.position.set(pose.x, pose.y, pose.z);
      root.rotation.set(pose.pitch || 0, pose.yaw, 0, 'YXZ');
      tail.emissiveIntensity = braking ? 1.7 : 0.4;
      for (const { pivot, wheel, front } of wheels) {
        if (front) pivot.rotation.y = pose.steer;
        wheel.rotation.x = pose.wheel;
      }
    },
  };
}

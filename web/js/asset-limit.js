// Four players can load a map at once through the temporary public endpoint.
// Bound image downloads as well as the scene loader's six geometry workers.
const pending = [];
let active = 0;
export function limitImageLoad(load) {
  return new Promise((resolve,reject) => { pending.push({load,resolve,reject}); drain(); });
}
function drain() {
  while (active < 8 && pending.length) {
    const {load,resolve,reject} = pending.shift(); active++;
    Promise.resolve().then(load).then(resolve,reject).finally(() => { active--; drain(); });
  }
}

import { Group } from 'three';

const skipParkedActors = import.meta.env.VITE_CPU_PARKED_ACTORS !== 'off';

// Pool entries are posed again before being shown. Explicit world-space reads
// still use Object3D.updateWorldMatrix, including while a model is parked.
export class ParkedActorGroup extends Group {
  override updateMatrixWorld(force?: boolean) {
    if (!skipParkedActors || this.visible) super.updateMatrixWorld(force);
  }
}

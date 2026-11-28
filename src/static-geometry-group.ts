import { Group, Matrix4, type Object3D } from 'three';

const cacheStaticMatrices = import.meta.env.VITE_CPU_STATIC_MATRICES !== 'off';

/**
 * Static geometry and explicitly registered animated branches under one owner.
 * Visibility, material changes and geometry buffer disposal do not invalidate
 * the local transforms of the static branches.
 */
export class StaticGeometryGroup extends Group {
  private readonly candidateWorld = new Matrix4();
  private readonly childrenBasis = new Matrix4();
  private readonly dynamicChildren = new Set<Object3D>();
  private childrenDirty = true;

  override add(...objects: Object3D[]) {
    this.childrenDirty = true;
    return super.add(...objects);
  }

  override remove(...objects: Object3D[]) {
    this.childrenDirty = true;
    for (const object of objects) this.dynamicChildren.delete(object);
    return super.remove(...objects);
  }

  addDynamic(...objects: Object3D[]) {
    this.add(...objects);
    for (const object of objects) {
      if (object.parent === this) this.dynamicChildren.add(object);
    }
    return this;
  }

  override updateMatrixWorld(force?: boolean) {
    if (!cacheStaticMatrices || !this.matrixWorldAutoUpdate) {
      this.childrenDirty = true;
      super.updateMatrixWorld(force);
      return;
    }
    if (this.matrixAutoUpdate) this.updateMatrix();
    const next = this.parent
      ? this.candidateWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix)
      : this.candidateWorld.copy(this.matrix);
    this.matrixWorld.copy(next);
    this.matrixWorldNeedsUpdate = false;
    // Other APIs can update this object's matrix alone. Compare against the
    // transform last propagated to the children, even under a forced traversal.
    if (!this.childrenDirty && this.childrenBasis.equals(next)) {
      for (const child of this.dynamicChildren) child.updateMatrixWorld(true);
      return;
    }
    for (const child of this.children) child.updateMatrixWorld(true);
    this.childrenBasis.copy(next);
    this.childrenDirty = false;
  }
}

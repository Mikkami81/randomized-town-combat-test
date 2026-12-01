// A lot contains 3 × 2 adjoining 10 m building cells.
export const urbanLotGap = { x: 10 / 3, z: 4 };
export const urbanLotPitch = { x: 30 + urbanLotGap.x, z: 20 + urbanLotGap.z };
// The exterior wall projects .17 m beyond its nominal cell.
export const urbanRoadSetback = .48;

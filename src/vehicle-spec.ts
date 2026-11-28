export const vehicleSpecs = {
  aav7: { width: 3.16, length: 7.10, height: 2.30, track: 1.35, wheelbase: 2.8, cameraHeight: 2.7 },
  humvee: { width: 2.38, length: 5.10, height: 1.86, track: .97, wheelbase: 1.61, cameraHeight: 2.3 },
  truck: { width: 2.72, length: 7.80, height: 2.74, track: 1.10, wheelbase: 2.52, cameraHeight: 3.25 },
  xm30: { width: 3.70, length: 7.80, height: 3.30, track: 1.52, wheelbase: 2.95, cameraHeight: 3.75 },
} as const;
export type VehicleKind = keyof typeof vehicleSpecs;

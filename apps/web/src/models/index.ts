import { clearTankTemplates } from './tanks';
import { disposeGeometries } from './geometry';
import { disposeMaterials } from './materials';
import { disposeTextures } from './textures';

export {
  TITAN_DEFAULT_RADIUS,
  type TankTeam,
  type TankModelType,
  type UnitModelType,
  type NodeKind,
} from './constants';
export { createTitanModel, animateTitanModel, type TitanRig } from './titan';
export { createTankModel, rollTracks, setTankDetail } from './tanks';
export { createHeadquartersModel, createResourceNodeModel, setHeadquartersWreck, setNodeProgress } from './structures';
export { footprintRadius, disposeObject } from './geometry';
export { createDesertEnvMap, configureRenderer, addDesertLights, aimSun } from './materials';

export function disposeModelAssets() {
  clearTankTemplates();
  disposeGeometries();
  disposeMaterials();
  disposeTextures();
}
export const disposeModelTextures = disposeModelAssets;
export { ModelEffects, animateNode, type DustKind } from './effects';
export { GroundMarks } from './groundMarks';
export { Wrecks, WRECK_LIMIT } from './wrecks';
export { createLaserModel, createProjectileModel, animateWeapon } from './weapons';

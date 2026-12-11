import { Euler, Group, MathUtils, Quaternion } from 'three';
import { makeRacket } from './racket-model.js';
import { poseQuaternion } from './orientation-math.js';

export class MovingRacket extends Group {
  constructor() {
    super();
    // Translation belongs to the parent; MPU rotation acts about the blade centre.
    this.racket = makeRacket({ showDirection: true });
    this.racket.scale.setScalar(0.42);
    // Ready grip: blade vertical, handle towards the bottom of the overhead view.
    // The fixed model mount is separate from the measured sensor rotation.
    this.racket.quaternion.setFromEuler(new Euler(0, -Math.PI / 2, 0, 'ZYX'));
    this.racket.visible = false;
    this.sensorFrame = new Group();
    this.sensorFrame.add(this.racket);
    this.add(this.sensorFrame);
    this.pose = new Quaternion();
    this.angles = new Euler(0, 0, 0, 'ZYX');
  }

  setPose(position, row, next, timeUs, available) {
    this.position.set(position.x, position.y, 0);
    const previous = row && row.time_us <= timeUs ? row : null;
    const pose = poseQuaternion(previous, available ? next : null, timeUs, this.pose);
    if (pose) {
      this.sensorFrame.quaternion.copy(pose);
      this.racket.visible = true;
      this.angles.setFromQuaternion(pose, 'ZYX');
    }
    return this.racket.visible ? [this.angles.x, this.angles.y, this.angles.z].map(MathUtils.radToDeg) : null;
  }
}

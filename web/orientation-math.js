import { Quaternion, MathUtils } from 'three';

export function poseQuaternion(row, next, timeUs, target = new Quaternion()) {
  const keys = ['qx', 'qy', 'qz', 'qw'];
  if (!row?.orientation_valid || !keys.every(key => Number.isFinite(row[key]))) return null;
  target.set(row.qx, row.qy, row.qz, row.qw).normalize();
  if (next?.orientation_valid && next.orientation_segment === row.orientation_segment && next.segment === row.segment
    && next.time_us > row.time_us && keys.every(key => Number.isFinite(next[key]))) {
    const fraction = MathUtils.clamp((timeUs - row.time_us) / (next.time_us - row.time_us), 0, 1);
    target.slerp(new Quaternion(next.qx, next.qy, next.qz, next.qw).normalize(), fraction);
  }
  return target;
}

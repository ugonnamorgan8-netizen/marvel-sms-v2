// Marvel's 26-lesson plan for a car learner, built on the FRSC DSSP "Uniform Curriculum for Driving Schools"
// (21 modules, dssp.frsc.gov.ng). Modules 12 (executive protection), 19 (tricycles/motorcycles), 20 (articulated
// vehicles) and 21 (earthmoving vehicles) belong to other courses and are left out. Each lesson is at least one hour.
// This is the school's own plan, not an FRSC document: the CEO can edit it in Settings → Lesson plan.
'use strict';

const MODULES = {
  1: 'Classroom Training in Driving', 2: 'Driver Orientation and Preparation', 3: 'The Art of Driving',
  4: 'Licensing of Vehicle and Drivers', 5: 'Basic Vehicle Mechanisms', 6: 'Basic Vehicle Maintenance',
  7: 'Safe Driving and Road Traffic Laws', 8: 'Client / Customer care in driving', 9: 'Basic First Aids & Cardio-pulmonary resuscitation',
  10: 'Road Traffic Crashes (RTC) Causes, Effects and Prevention', 11: 'Tyres and Safety', 12: 'Executive Protection Driving Techniques',
  13: 'Defensive Driving Techniques (DDT)', 14: 'Effect of Alcohol and Drugs on Driving', 15: 'Sharing the Road with other Users',
  16: 'Automobile Fire Prevention', 17: 'Safety Guidelines for Special Driving Conditions', 18: 'Road Signs and Markings',
  19: 'Tricycles, Motorcycle riding and Mechanisms', 20: 'Driving articulated Vehicles (Tankers / Trailers)', 21: 'Earthmoving Vehicles',
};

// kind: theory (classroom), practical (in the car) or both.
const DEFAULT_PLAN = [
  { title: 'Welcome to driving school: how the course works, safety rules in and around the car', module: 1, kind: 'theory' },
  { title: "The driver's duties and attitude, documents to carry, getting ready to drive", module: 2, kind: 'theory' },
  { title: 'Licensing of vehicles and drivers: licence classes, learner permit, renewal and the FRSC test', module: 4, kind: 'theory' },
  { title: 'How a car works: engine, gearbox, clutch, brakes and steering', module: 5, kind: 'theory' },
  { title: 'Daily checks before driving: oil, water, brake fluid, lights, battery, wipers', module: 6, kind: 'both' },
  { title: 'Tyres and safety: pressure, tread, spare tyre and changing a wheel', module: 11, kind: 'practical' },
  { title: 'Cockpit drill: seat, mirrors, seat belt, controls and dashboard warning lights', module: 3, kind: 'practical' },
  { title: 'Starting the engine, moving off and stopping safely', module: 3, kind: 'practical' },
  { title: 'Steering control and changing gears smoothly', module: 3, kind: 'practical' },
  { title: 'Clutch control, slow-speed driving and hill starts', module: 3, kind: 'practical' },
  { title: 'Road signs and markings: regulatory, warning and information signs', module: 18, kind: 'theory' },
  { title: 'Road traffic laws and the Highway Code: speed limits, right of way, offences', module: 7, kind: 'theory' },
  { title: 'Junctions: turning left and right, giving way, using signals', module: 7, kind: 'practical' },
  { title: 'Roundabouts, traffic lights and pedestrian crossings', module: 7, kind: 'practical' },
  { title: 'Reversing in a straight line, round a corner and the three-point turn', module: 3, kind: 'practical' },
  { title: 'Parking: parallel, bay and on a slope', module: 3, kind: 'practical' },
  { title: 'Sharing the road: pedestrians, motorcycles, tricycles, buses and trucks', module: 15, kind: 'both' },
  { title: 'Defensive driving 1: observation, mirror checks, following distance, spotting hazards', module: 13, kind: 'theory' },
  { title: 'Defensive driving 2: lane discipline, overtaking and dual-carriageway driving', module: 13, kind: 'practical' },
  { title: 'Special driving conditions: night, rain, harmattan haze, floods and bad roads', module: 17, kind: 'theory' },
  { title: 'Effects of alcohol, drugs and tiredness on driving', module: 14, kind: 'theory' },
  { title: 'Road traffic crashes: causes, effects, prevention and what to do at a crash scene', module: 10, kind: 'theory' },
  { title: 'Basic first aid and CPR', module: 9, kind: 'theory' },
  { title: 'Preventing car fires and using a fire extinguisher', module: 16, kind: 'both' },
  { title: 'Courtesy on the road, customer care and professional conduct', module: 8, kind: 'theory' },
  { title: 'Revision and mock test: a full supervised drive and Highway Code CBT practice', module: 3, kind: 'both' },
];

const KINDS = ['theory', 'practical', 'both'];

/** Checks a plan sent by the CEO and returns a clean copy (or throws a message). */
function clean(plan) {
  if (!Array.isArray(plan) || plan.length < 1 || plan.length > 60) throw new Error('The lesson plan needs between 1 and 60 lessons');
  return plan.map((l, i) => {
    const title = String(l?.title || '').trim().slice(0, 150);
    if (!title) throw new Error(`Lesson ${i + 1} needs a title`);
    const module = Number(l.module);
    return { title, module: MODULES[module] ? module : null, kind: KINDS.includes(l.kind) ? l.kind : 'both' };
  });
}

module.exports = { MODULES, DEFAULT_PLAN, KINDS, clean };

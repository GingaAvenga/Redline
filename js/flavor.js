// Story lines for every upgrade level. Line n is shown when the upgrade reaches level n.
// Lookup order: series id, then garage tree, then discipline family. {driver} and {team} are filled in.
// All companies and people are fictional.

const kartDriver = {
  craft: [
    'You stop lunging up the inside at every corner. Mostly.',
    'A club veteran shows you how to set up a pass a corner early.',
    'You learn to leave a kart\'s width. Fewer bent track rods.',
    'Defending without blocking: you hold position and keep your nose clean.',
    'Rivals give you room now. Your reputation arrives before you do.',
    'Clean, brave, calculated. The club\'s younger drivers study your onboards.',
  ],
  consist: [
    'Evening practice with a stopwatch and a notebook.',
    'You stop overdriving the corner entries. The lap times tighten up.',
    'Ten laps within two tenths. Your mum frames the timing sheet.',
    'A sports psychology student at the local college works with you for free.',
    'Metronome. The same lap, every lap, in any conditions.',
  ],
  tyre: [
    'You learn what a graining tire feels like. And sounds like.',
    'Smooth hands, smooth feet: the rears last the whole final.',
    'You start reading the tread at the end of every session.',
    'Pressures set for the day\'s temperature, not the calendar.',
    'Your tires look almost new after a race. Everyone else\'s look chewed.',
  ],
  launch: [
    'Clutch starts in the supermarket car park after school.',
    'Rolling starts: hug the inside, elbows out.',
    'Reaction drills on a phone app, every night before bed.',
    'Two places gained at every start. It has become a party trick.',
  ],
};

const juniorDriver = {
  craft: [
    'Wheel-to-wheel in cars is different. You learn that the expensive way.',
    'A former champion coaches your racecraft between rounds.',
    'You learn to read a rival\'s line two corners ahead.',
    'Late-braking moves that stick, without contact.',
    'You race hard and clean. The stewards rarely hear your name.',
    'Rivals would rather concede than pick a fight with {driver}.',
  ],
  consist: [
    'A real fitness plan: you stop fading at the end of races.',
    'Simulator laps until every track is muscle memory.',
    'You stop making the same mistake twice.',
    'Neck training, cardio and a nutritionist who confiscates your snacks.',
    'Lap times like a metronome, from lights to flag.',
  ],
  tyre: [
    'You learn to tell front-axle drop-off from rear-axle drop-off.',
    'Long-run practice: degradation finally makes sense.',
    'Smooth inputs keep the tires in their working window.',
    'You feel the drop-off coming and drive around it.',
    'Your engineer stops asking about tire life. You always have some left.',
  ],
  launch: [
    'Clutch bite-point drills on the simulator.',
    'Practice starts at the end of every session.',
    'Clean launches into a clean first corner.',
    'You gain places off the line almost every race.',
  ],
};

const topDriver = {
  craft: [
    'Racing at this level is brutal. You learn to pick your fights.',
    'A former champion becomes your mentor.',
    'You learn who gives room and who never does.',
    'Your moves are so clean the stewards don\'t bother looking.',
    'Wheel to wheel with champions, and winning those fights.',
    '{driver}\'s overtakes lead the highlight reels every week.',
  ],
  consist: [
    'A performance coach travels with you to every race.',
    'Jet lag, heat and pressure: you are learning to handle all three.',
    'Hundreds of simulator laps before every race weekend.',
    'Mistakes have become rare. Your engineer has stopped wincing.',
    'Race after race without an error. That is how titles are won.',
  ],
  tyre: [
    'The tire engineers teach you the compound windows.',
    'You manage temperatures, not just wear.',
    'You can stretch a stint when the strategy needs it.',
    'Your tire management opens strategies other teams can\'t run.',
    'You make one-stop races work when nobody else can.',
  ],
  launch: [
    'Launch procedures rehearsed with the engineers.',
    'Clutch maps tuned for every grid.',
    'Perfect getaways, even from the dirty side of the grid.',
    'The best starter in the field.',
  ],
};

const stockDriver = {
  craft: [
    'Rubbing is racing. Just not every lap.',
    'A veteran spotter keeps you out of trouble.',
    'You learn when to push and when to wait for the end.',
    'Three wide and nobody wrecked: you have figured it out.',
    'Other drivers trust you on their bumper.',
    'You win the fights you pick and stay out of the rest.',
  ],
  consist: [
    'Long-run practice: keeping a car together for the whole race.',
    'Cool suits and a lot of water. The heat stops getting to you.',
    'You hit your marks lap after lap.',
    'Your crew chief has stopped yelling on the radio.',
    'Steady, smooth, fast. Every single lap.',
  ],
  tyre: [
    'You learn what a tire falling off feels like.',
    'A gentle right foot saves the right rear.',
    'You save tires early so you have them late.',
    'Running the bottom groove to protect the rubber.',
    'Best long-run speed in the field.',
  ],
  launch: [
    'Practising restarts in the shop parking lot.',
    'You learn to time the restart zone.',
    'You pick the right lane on every restart.',
    'You win most restarts. Rivals hate it.',
  ],
};

const sportsDriver = {
  craft: [
    'Traffic teaches you patience.',
    'A veteran endurance driver coaches you.',
    'You learn to slice past slower cars without losing time.',
    'Clean racing, all night long.',
    'Your teammates trust you with the car in traffic.',
    'Hours into a race and you still haven\'t put a wheel wrong.',
  ],
  consist: [
    'Night practice: hours of driving in the dark.',
    'Endurance fitness. You can triple-stint now.',
    'Your lap times barely change through a stint.',
    'Consistent even after hours behind the wheel.',
    'Your engineer calls you the metronome.',
  ],
  tyre: [
    'You learn to make a set last a double stint.',
    'Pressures adjusted for night and day.',
    'You can triple-stint a set of tires.',
    'Your tire life beats the manufacturer\'s own numbers.',
    'Your tire calls start winning races.',
  ],
  launch: [
    'Rolling-start practice behind the safety car.',
    'You learn to jump the restarts.',
    'Clean, quick exits from the slow corners.',
    'The best restarts in the field.',
  ],
};

const p2p = [
  'You learn to save push-to-pass for the end of the race.',
  'Boost maps that hit harder.',
  'You use it to defend, not just attack.',
  'Your engineer radios exactly when to spend each second.',
  'Push-to-pass as a weapon: you never waste a second of it.',
];

const protoCar = {
  power: [
    'A spec engine, freshly rebuilt.',
    'Better cooling for the long stints.',
    'Engine maps for Le Mans and the shorter races.',
    'Your engine partner gives you their best units.',
    'Strong and reliable for twenty-four hours.',
    'The best engine in the class.',
  ],
  grip: [
    'High-downforce kit for the twisty tracks.',
    'A damper program built for the bumps at Sebring.',
    'Aero balance tuned for night and day.',
    'The class of the field through the fast corners.',
    'A setup that works on every track.',
    'Factory-level aero work.',
  ],
  top: [
    'Low-drag kit for Le Mans.',
    'Gear ratios for the long straights.',
    'Bodywork sealed for less drag.',
    'Fastest in class down the Mulsanne.',
    'Top speeds that make rivals recheck their data.',
  ],
};

export const FLAVOR = {
  // ---------------- karting ----------------
  kart: {
    ...kartDriver,
    power: [
      'Your dad rebuilds the carburettor on the kitchen table. It idles. Mostly.',
      'A fresh clutch from the club swap meet. No more bogging off the line.',
      'A local engine builder tunes it "as a favour". He wants your old tires.',
      'A proper dyno session: you finally know what you\'re working with.',
      'A blueprinted motor from a respected builder. Rivals start asking questions.',
      'The best motor in the paddock. The club scrutineer checks it twice.',
    ],
    grip: [
      'Tire pressures written on masking tape on the steering wheel.',
      'A softer rear axle borrowed from a friend. It finally turns in.',
      'Caster and camber set with a real gauge instead of guesswork.',
      'Last year\'s champion\'s old chassis, straightened and rebuilt.',
      'Corner weights balanced to the gram on borrowed scales.',
      'A brand-new chassis, set up for each track. The kart feels alive.',
    ],
    top: [
      'A taller sprocket for the long straight. No more hitting the limiter.',
      'A fresh chain and a proper alignment tool.',
      'Gear charts for every track, laminated.',
      'A low-drag nose cone, and you learn to tuck your elbows in.',
      'Gearing perfected for every circuit on the calendar.',
    ],
    spons: [
      'Dave\'s Hardware puts its logo on your nose cone for a box of spanners.',
      'Mario\'s Pizza signs on: free slices for the crew after every race.',
      'The car dealership in town pays for a season of tires.',
      'A regional sports-drink brand signs you. The kart gets a real livery.',
      'A karting academy backs you in exchange for coaching its juniors.',
      'A national young-driver program calls: there\'s money to step up to cars.',
    ],
    eng: [
      'A second-hand lap timer zip-tied to the steering wheel.',
      'A cheap data logger: your first throttle trace.',
      'You overlay your trace on the fastest driver\'s and find two tenths.',
      'Every bolt torqued and logged. Nothing falls off any more.',
      'A real maintenance schedule. The kart simply does not break.',
    ],
  },

  // ---------------- junior open-wheel (F4, F2, Indy NXT) ----------------
  junior: {
    ...juniorDriver,
    power: [
      'The spec engine comes back from its rebuild better than it left.',
      'A cooling upgrade: no more power fade in the hot races.',
      'Engine mileage planned so the fresh units go to the fast tracks.',
      'Throttle maps tuned for each circuit by a borrowed engineer.',
      'Your engine builder saves their best unit for you.',
      'The fastest spec engine on the grid. Allegedly.',
    ],
    grip: [
      'Ride height lowered until the plank just survives scrutineering.',
      'Damper settings from a real engineer, not an internet forum.',
      'A shaker-rig session finds grip you didn\'t know was there.',
      'Spring rates tailored to each track\'s kerbs.',
      'Your setup becomes the paddock\'s worst-kept secret.',
      'The car is glued to the road. Your engineer finally smiles.',
    ],
    top: [
      'Wings trimmed a click for the straights.',
      'Taped seams and polished bodywork: free speed.',
      'A low-drag rear wing for the fast tracks.',
      'Gear ratios optimised for every circuit.',
      'Top of the speed trap at every round.',
    ],
    crew: [
      'Two mechanics, borrowed jacks and a lot of shouting.',
      'Pit-stop rehearsal every Friday.',
      'Wheel guns that don\'t jam. Revolutionary.',
      'The crew trains with a former pit-crew coach.',
      'Wheel-gun specialists poached from a sportscar team.',
      'The fastest stops in the series, every round.',
    ],
    eng: [
      'Your first simulator: a seat, a wheel and three screens in a garage.',
      'The simulator finally matches the real car.',
      'Every part tracked and replaced on time. No more surprise failures.',
      'A full-time data engineer joins {team}.',
      'You arrive at every track already knowing the setup.',
    ],
  },
  f4: {
    spons: [
      'The young-driver program money arrives, with a long list of appearance days.',
      'A tool brand puts its name on your sidepods.',
      'A regional airline flies the team to every round.',
      'A tech start-up wants its logo on your helmet.',
      'A national bank\'s youth program adopts {driver}.',
      'Feeder-series teams are calling. The money for Formula 2 or Indy NXT is there.',
    ],
  },
  f2: {
    drs: [
      'Your engineers clean up the airflow behind the flap.',
      'A new rear wing that opens faster.',
      'Flap angle trimmed to shed more drag.',
      'DRS trains have become your hunting ground.',
    ],
    spons: [
      'A watch brand sponsors your podium celebrations. They want more podiums.',
      'A logistics company covers freight to the overseas rounds.',
      'A national airline puts its colours on your car.',
      'A Grand Prix team\'s young-driver academy takes an interest.',
      'An energy company offers a multi-year deal.',
      'A Grand Prix team names {driver} its reserve driver. The race seat is next.',
    ],
  },
  nxt: {
    p2p,
    spons: [
      'An Indianapolis car dealer group backs your rookie season.',
      'A motor-oil brand runs you in its colours.',
      'A national hardware chain puts you in its adverts.',
      'IndyCar teams start studying your telemetry.',
      'Your car goes on display at the Speedway museum, sponsor stickers and all.',
      'An IndyCar team signs {driver} for next season. The deal is done at the Speedway.',
    ],
  },

  // ---------------- top open-wheel (Grand Prix, IndyCar) ----------------
  top: {
    ...topDriver,
    crew: [
      'Your crew is good. Not top-level good. Yet.',
      'A new wheel-nut design takes time off every stop.',
      'Daily pit-stop practice at the factory.',
      'A pit-crew coach defects from a rival team.',
      'Sub-two-second stops become routine.',
      'Fastest pit crew of the season.',
    ],
    eng: [
      'The simulator is finally yours on Thursdays.',
      'Dyno testing catches failures before they happen on track.',
      'A technical director joins from a front-running team.',
      'Live data analysis from the factory during every race.',
      'The car is fast and bulletproof.',
    ],
  },
  gp: {
    power: [
      'A customer power unit, last year\'s spec.',
      'Combustion upgrades from the engine supplier.',
      'A works-spec turbo arrives mid-season.',
      'A new fuel blend from your fuel partner: free power.',
      'Full works power unit. Nothing "customer" about it any more.',
      'The strongest power unit on the grid. Rivals file protests.',
    ],
    grip: [
      'A new floor edge. The car stops snapping mid-corner.',
      'A front-wing update for sharper turn-in.',
      'Wind-tunnel time well spent: more downforce, no extra drag.',
      'A major aero package in time for the fast tracks.',
      'Your car is the class of the high-speed corners.',
      'Rival teams photograph your floor in the garage. You put up screens.',
    ],
    aa: [
      'Straight Mode flaps reshaped for lower drag.',
      'Faster actuators: the wings open earlier on corner exit.',
      'More stable switches between Corner Mode and Straight Mode.',
      'A new rear wing designed around Straight Mode.',
      'Fastest through the speed trap with the wings open.',
    ],
    ers: [
      'Better harvesting under braking.',
      'A larger, lighter battery pack.',
      'Energy-management software from the factory.',
      'Recharging on the straights without running out early.',
      'You never run out of battery when it matters.',
    ],
    om: [
      'You learn when Overtake Mode pays off and when it just drains the battery.',
      'Better timing: you deploy where the pass actually happens.',
      'You use it to defend as well as to attack.',
      'Your engineer plans every deployment around the next two corners.',
      'When {driver} gets within a second, the whole grid knows what\'s coming.',
    ],
    spons: [
      'A title sponsor arrives. {team} gets a longer name.',
      'A luxury watchmaker signs you as an ambassador.',
      'A global streaming service films your season.',
      'A drinks giant buys the top of your helmet.',
      'A fashion house designs the team\'s race suits.',
      '{driver} is now one of the most recognisable athletes on the planet.',
    ],
  },
  indy: {
    p2p,
    power: [
      'A twin-turbo V6 from the engine supplier, standard spec.',
      'Better engine mapping for the ovals.',
      'A fresh engine saved for the big races.',
      'Boost and fuel maps tuned for each track.',
      'Your engine supplier hands you their best units.',
      'The strongest engine package in the paddock.',
    ],
    grip: [
      'A damper program with a specialist supplier.',
      'Oval setup notes from a veteran engineer.',
      'A new spring package for the road courses.',
      'Weight jacker tuned for the banking.',
      'Your car handles in traffic like nobody else\'s.',
      'A setup that works everywhere, from Long Beach to the Speedway.',
    ],
    top: [
      'Speedway trim: wing angles shaved down.',
      'Polished, sealed bodywork for the ovals.',
      'A low-drag setup that still handles.',
      'Gearing optimised for every track.',
      'Fastest through the speed trap at the Speedway.',
    ],
    hybrid: [
      'The hybrid unit is installed and working. Mostly.',
      'Better energy harvesting under braking.',
      'Deployment mapped for every corner exit.',
      'Smarter regeneration: more power where it matters.',
      'The best hybrid deployment in the paddock.',
    ],
    spons: [
      'A national restaurant chain sponsors your season.',
      'An auto-parts retailer puts you in its TV adverts.',
      'An oil company backs your Speedway program.',
      'A trucking company joins as an associate sponsor.',
      'A national bank funds your full season.',
      '{driver}\'s face is on the billboards outside the Speedway.',
    ],
  },

  // ---------------- stock cars ----------------
  stock: {
    ...stockDriver,
    power: [
      'A crate engine from a local shop. Loud and honest.',
      'Headers and a new intake from the parts catalog.',
      'A proper engine builder does the internals.',
      'Dyno-tuned for the short tracks.',
      'A leased engine from a top shop.',
      'The strongest motor in the garage. Inspectors take it apart. It\'s legal.',
    ],
    grip: [
      'Spring rubbers and a lot of guesswork.',
      'A crew chief who knows how to set up for the banking.',
      'A shock package from a specialist builder.',
      'Track bar and wedge adjustments that actually work.',
      'The car drives off the corners like it\'s on rails.',
      'Handling so good a bigger team hires your crew chief away. You hire him back.',
    ],
    top: [
      'Body panels straightened and sealed.',
      'Grille tape for the faster tracks.',
      'Wind-tunnel time for the body.',
      'A low-drag body package for the big tracks.',
      'The fastest car on the straights.',
    ],
    draft: [
      'You learn that the draft works best when you push.',
      'Spoiler and nose shaped to hook up in the draft.',
      'Bump-drafting practice with a friendly rival.',
      'You find drafting partners who trust you.',
      'In the draft, your car snaps up to the bumper ahead like a magnet.',
    ],
    crew: [
      'Volunteers going over the wall. Lots of enthusiasm.',
      'A trained jackman and real tire changers.',
      'Pit practice at the shop every week.',
      'Former college athletes join the crew.',
      'Stops under twelve seconds.',
      'The best pit crew in the series.',
    ],
    twotire: ['Your crew chief starts calling two-tire stops to steal track position.'],
    eng: [
      'A shop manual and a lot of coffee.',
      'Shaker-rig time at a bigger team\'s shop.',
      'Parts tracked and replaced on schedule.',
      'A full-time engineer joins {team}.',
      'Not one mechanical failure all season.',
    ],
  },
  late: {
    spons: [
      'A local tire shop puts its name on your quarter panels.',
      'A barbecue joint sponsors you in exchange for a hood decal.',
      'A regional grocery chain signs you.',
      'A trucking company backs your season.',
      'A national parts store gives you a full sponsorship.',
      'A Truck Series team calls. Your sponsors will cover the seat.',
    ],
  },
  truck: {
    spons: [
      'A regional bank sponsors your first Truck Series start.',
      'A power-tool brand signs on.',
      'A big-box retailer puts you in its TV adverts.',
      'A Cup team\'s development program takes notice.',
      'A national fast-food chain sponsors your season.',
      'A Cup Series team offers {driver} a fully funded seat.',
    ],
  },
  cup: {
    spons: [
      'A soft-drink company puts you on its cans.',
      'A national insurance company sponsors you.',
      'A big-box store gives you a full-season deal.',
      'A brewery runs a special paint scheme for the big race.',
      'A car manufacturer signs {driver} as a factory driver.',
      '{driver} is a household name across America.',
    ],
  },

  // ---------------- sports cars and endurance ----------------
  sports: {
    ...sportsDriver,
    crew: [
      'A small crew that does everything, including the cooking.',
      'Refuelling and tire practice every day.',
      'Driver-change drills: seat inserts and belts, again and again.',
      'A full-time pit-crew coach joins.',
      'The best pit work in the paddock.',
      'Your crew wins the pit-stop award at Le Mans.',
    ],
    eng: [
      'A part-time data engineer.',
      'Reliability testing: twenty-four hours on the dyno.',
      'A simulator program with the manufacturer.',
      'A full engineering team, analysing data through the night.',
      'The car never breaks.',
    ],
    fuel: [
      'Lean engine maps for the long stints.',
      'You learn to lift and coast.',
      'Fuel-system updates squeeze out every legal drop.',
      'Engine maps that save fuel without losing time.',
      'One stop fewer than everyone else.',
    ],
  },
  gt: {
    power: [
      'A used GT car with a tired engine.',
      'A fresh engine rebuild.',
      'Engine maps tuned within the Balance of Performance.',
      'A works engine from the manufacturer.',
      'The best engine in the class.',
      'Rivals lobby for a BoP change. They get it. You\'re still fast.',
    ],
    grip: [
      'Splitter and wing set up by a friend.',
      'Proper alignment and corner weights.',
      'An aero-kit update from the manufacturer.',
      'A damper program with a specialist.',
      'Best in class through the fast corners.',
      'A factory-spec setup for every track.',
    ],
    top: [
      'Low-drag wing settings.',
      'Gearing optimised for each track.',
      'Body panels sealed for less drag.',
      'A low-drag kit for the fast tracks.',
      'Fastest in class on the straights.',
    ],
    tc: [
      'Traction control mapped for the rain.',
      'Settings for every corner on the circuit.',
      'Less wheelspin, faster exits.',
      'The best traction in the class.',
    ],
    abs: [
      'ABS calibrated for each circuit.',
      'Later braking points, safely.',
      'ABS tuned for worn tires.',
      'The best braking in the class.',
    ],
  },
  gt4: {
    spons: [
      'A local car dealer backs your GT4 debut.',
      'A tire brand puts you in its brochure.',
      'A watch company sponsors your endurance rounds.',
      'A national car-rental company signs you.',
      'The manufacturer\'s customer-racing program supports you.',
      'Your sponsors pay for a GT3 seat.',
    ],
  },
  gt3: {
    spons: [
      'A luxury car dealer backs your GT3 season.',
      'A clothing brand designs the team kit.',
      'A tech company signs a multi-year deal.',
      'The manufacturer gives you factory support.',
      'Endurance teams start studying your stints.',
      'Your sponsors fund an LMP2 seat at Le Mans.',
    ],
  },
  proto: { ...protoCar },
  hyper: {
    ...protoCar,
    power: [
      'A new hybrid powertrain, still being debugged.',
      'Combustion engine updates from the factory.',
      'Better mapping within the Balance of Performance.',
      'Factory power and factory support.',
      'Reliable power for twenty-four hours.',
      'The strongest powertrain in the class.',
    ],
    hybrid: [
      'The front-axle motor is installed and working.',
      'Better energy harvesting under braking.',
      'Deployment mapped for every corner exit.',
      'Smarter energy management across a stint.',
      'The best hybrid system in the class.',
    ],
  },
  lmp2: {
    spons: [
      'A watchmaker sponsors your Le Mans entry.',
      'A logistics company backs your season.',
      'A fuel company joins as a partner.',
      'A Hypercar manufacturer takes notice.',
      'Your sponsors fund a full season.',
      'A Hypercar manufacturer offers {driver} a factory seat.',
    ],
  },
};
FLAVOR.hyper.spons = [
  'The factory budget arrives. So do the expectations.',
  'A global tech company buys the top of the car.',
  'A luxury brand designs the team kit.',
  'Bigger budget, bigger expectations, bigger hospitality suite.',
  '{driver} becomes the face of the manufacturer\'s racing program.',
  'The manufacturer builds its next road-car campaign around {driver}.',
];

const FAMILY = { kart: 'kart', f4: 'junior', f2: 'junior', nxt: 'junior', gp: 'top', indy: 'top', late: 'stock', truck: 'stock', cup: 'stock', gt4: 'sports', gt3: 'sports', lmp2: 'sports', hyper: 'sports' };
const TREE = { kart: 'kart', f4: 'junior', f2: 'junior', nxt: 'junior', gp: 'gp', indy: 'indy', late: 'stock', truck: 'stock', cup: 'stock', gt4: 'gt', gt3: 'gt', lmp2: 'proto', hyper: 'hyper' };

// Story line for a node at a level (1-based); '' at level 0.
export function flavor(tierId, type, level) {
  if (level < 1) return '';
  const list = FLAVOR[tierId]?.[type] || FLAVOR[TREE[tierId]]?.[type] || FLAVOR[FAMILY[tierId]]?.[type] || [];
  return list[Math.min(level, list.length) - 1] || '';
}

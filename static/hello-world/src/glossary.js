export const GLOSSARY_CATEGORIES = [
  'Preset & Style Basics',
  'GSD Metrics & Targets',
  'Floor Flow & Balancing',
  'Shocks & Simulation',
  'Export & Payroll Economics',
];

export const GLOSSARY = [
  // 1. Preset & Style Basics
  {
    key: 'presetLabel',
    term: 'Preset Button (e.g., GSD-BRIEF-01 · Brief (8 Mo → 11 Ops))',
    category: 'Preset & Style Basics',
    short:
      'Quick-switch preset format: GSD = standard method study, GSD-BRIEF-01 = anonymized garment style ID, Brief = product type, 8 Mo = 8 operators on the line, and 11 Ops = 11 sequential sewing operations.',
  },
  {
    key: 'styleCode',
    term: 'Style Code (e.g., GSD-BRA-01, GSD-BRIEF-01, GSD-BODY-01)',
    category: 'Preset & Style Basics',
    short:
      'Anonymized factory style identifier showing garment family (BRA, BRIEF, BODY bodysuit) instead of proprietary buyer style numbers.',
  },
  {
    key: 'mo',
    term: 'Mo (Manpower / Present Operators)',
    category: 'Preset & Style Basics',
    short:
      'Number of sewing operators staffed or currently present on the line. Fewer operators than operations means some workers share multiple steps (Couple O:P).',
  },
  {
    key: 'ops',
    term: 'Ops (Operations)',
    category: 'Preset & Style Basics',
    short:
      'Number of individual sewing or inspection steps (sequences SQ 1..N) required to finish one garment from start to finish.',
  },
  {
    key: 'dataSource',
    term: 'Anonymized Real GSD Data vs Representative / Custom Data',
    category: 'Preset & Style Basics',
    short:
      'Anonymized Real GSD Data uses real factory SMVs, operation sequences, machine types, and target tables (with style codes masked). Representative Data uses synthetic benchmark lines, and Custom GSD Style reflects user-entered or pasted CSV breakdowns.',
  },

  // 2. GSD Metrics & Targets
  {
    key: 'gsd',
    term: 'GSD (General Sewing Data)',
    category: 'GSD Metrics & Targets',
    short:
      'Predetermined motion-time standard used in apparel manufacturing to break every sewing step into repeatable standard minutes (SMV) for fair line balancing and costing.',
  },
  {
    key: 'smv',
    term: 'SMV (Standard Minute Value)',
    category: 'GSD Metrics & Targets',
    short:
      'Standard minutes allowed to complete one garment unit at 100% performance, including machine time, handling, and bundle/personal allowances.',
  },
  {
    key: 'totalSmv',
    term: 'Total SMV',
    category: 'GSD Metrics & Targets',
    short:
      'Sum of SMVs across all operations in the garment. Total work content needed to produce one piece.',
  },
  {
    key: 'pitch',
    term: 'Balancing Time (Pitch / Takt Time)',
    category: 'GSD Metrics & Targets',
    short:
      'Ideal cycle time per piece across present operators: Total SMV ÷ Present Operators (Mo). Each station tries to stay near this pitch to keep the line balanced.',
  },
  {
    key: 'calcWp',
    term: 'Calc W/P (Calculated Workplaces)',
    category: 'GSD Metrics & Targets',
    short:
      'Theoretical workstations needed at Pitch: Operation SMV ÷ Balancing Time. Values under 1.0 can be combined under one coupled operator.',
  },
  {
    key: 'actEff',
    term: 'Act Eff. (Actual Operator Allocation)',
    category: 'GSD Metrics & Targets',
    short:
      'Fraction of an operator’s shift time assigned to this operation (e.g., 0.55 means 55% of one operator’s time). Shown as 0.00 when the station is offline.',
  },
  {
    key: 'wp',
    term: 'W/P (Workplaces / Machine Seats)',
    category: 'GSD Metrics & Targets',
    short:
      'Physical machine workstations currently active on the floor. A line with 8 Mo and 9 W/P has 8 operators covering 9 machine seats.',
  },
  {
    key: 'sq',
    term: 'SQ (Operation Sequence)',
    category: 'GSD Metrics & Targets',
    short:
      'Step order (1, 2, 3...) along the garment assembly path from first seam to final inspection.',
  },
  {
    key: 'machineCodes',
    term: 'M/C Codes (2NOL, NLAT, DNFC, 1SNL, BTMC, ZZ, F/L)',
    category: 'GSD Metrics & Targets',
    short:
      'Factory sewing machine codes: 1SNL = Single-Needle Lockstitch, 2NOL = 2-Needle Overlock, NLAT/DNFC/F/L = Flatlock/Elasticator, BTMC = Bar-Tack, ZZ = Zigzag, INSP = Inspection.',
  },
  {
    key: 'target',
    term: '100% GSD Target & Target Matrix (120% / 100% / 80% / 70%)',
    category: 'GSD Metrics & Targets',
    short:
      'Standard pieces per hour at each efficiency level: (Mo × 60 ÷ Total SMV) × Efficiency%. 100% is full standard pace; factories track 70%–120% bands for learning curves and incentives.',
  },

  // 3. Floor Flow & Balancing
  {
    key: 'couple',
    term: 'Couple O:P (Operator-to-Operation Coupling)',
    category: 'Floor Flow & Balancing',
    short:
      'One skilled operator handles 2 (or up to 3) operations split by time share (e.g., 55% + 45%), either walking between adjacent U-line machine seats or sharing the same machine.',
    long:
      'Why does an operator switch between two machines of the same type (e.g., Close bottom SQ 1 at 55% + Close right side SQ 4 at 45% on two 2NOL overlocks in GSD-BRIEF-01)? Because SQ 2 and SQ 3 (flatlock gusset & leg elastic) run in between. Keeping two machine seats in U-line flow prevents backward bundle carry and avoids machine guide/thread changeovers, using spare W/P for only a few steps of walking. When sequential ops sit side-by-side or spares are tight, operators can share one machine instead (e.g., Bar-Tack in GSD-BODY-01).',
  },
  {
    key: 'uLine',
    term: 'U-Shaped Machine Layout',
    category: 'Floor Flow & Balancing',
    short:
      'Cellular floor arrangement shaped like a U so coupled operators can walk short cross-aisle paths (↔ SQ #) between front and back operations without backtracking bundles.',
  },
  {
    key: 'dag',
    term: 'Operation Flow DAG (Directed Acyclic Graph)',
    category: 'Floor Flow & Balancing',
    short:
      'Dependency graph showing how sub-assemblies join in sequence toward the final garment. Color shows starvation, tight balance, or healthy flow.',
  },
  {
    key: 'bottleneck',
    term: 'Bottleneck Station',
    category: 'Floor Flow & Balancing',
    short:
      'The slowest active operation (or an unstaffed 0-capacity operation) that caps the output rate of the entire sewing line.',
  },
  {
    key: 'capacity',
    term: 'Cap (pcs/h)',
    category: 'Floor Flow & Balancing',
    short:
      'Station throughput in pieces per hour based on its SMV, operator skill/efficiency, assigned share, and machine uptime.',
  },
  {
    key: 'wait',
    term: 'Operator Wait Time',
    category: 'Floor Flow & Balancing',
    short:
      'Idle minutes per shift lost when a downstream station starves for work or an operator sits idle due to an upstream breakdown or missing partner.',
  },
  {
    key: 'efficiency',
    term: 'Line Efficiency %',
    category: 'Floor Flow & Balancing',
    short:
      'Ratio of earned standard minutes produced to total operator minutes spent on the line during the shift.',
  },
  {
    key: 'wip',
    term: 'WIP (Work In Progress)',
    category: 'Floor Flow & Balancing',
    short:
      'Unfinished garment bundles queued in front of an operation. High WIP builds up before a bottleneck; 0 WIP after a stopped station indicates starvation.',
  },

  // 4. Shocks & Simulation
  {
    key: 'shocks',
    term: 'Floor Shocks (Absenteeism & Machine Breakdown)',
    category: 'Shocks & Simulation',
    short:
      'Live disruptions applied to the shift: absent operators drop their assigned stations to 0 pcs/h, and down machines block production until repaired or swapped.',
  },
  {
    key: 'simulatedOutput',
    term: 'Simulated Output vs GSD Target',
    category: 'Shocks & Simulation',
    short:
      'Actual predicted pieces for the 8-hour shift computed by the execution twin from individual station capacities and dependency starvation—often lower than static GSD Target when bottlenecks exist.',
  },
  {
    key: 'rawNaiveLinePulse',
    term: 'Raw → Naive → Supervisor → LinePulse Tiers',
    category: 'Shocks & Simulation',
    short:
      'Raw = line output right after the shocks with no fix. Naive = swap broken machines to spares only. Supervisor = the whole-operator moves a floor supervisor would make by hand (fill empty stations, move a helper to the slowest station). LinePulse = optimized plan adding station swaps, Couple O:P splitting and shared-machine time-slicing.',
  },
  {
    key: 'moveTypes',
    term: 'Move Types (REASSIGN, MACHINE_SWAP, SWAP, COUPLE)',
    category: 'Shocks & Simulation',
    short:
      'REASSIGN moves an operator between operations; MACHINE_SWAP shifts work onto a spare working machine; SWAP exchanges two operators so the faster specialist runs the heavier bottleneck; COUPLE splits time across 2–3 operations or time-slices a partly-idle machine.',
  },

  // 5. Export & Payroll Economics
  {
    key: 'vesselCutoff',
    term: 'Vessel Cutoff & PO Risk',
    category: 'Export & Payroll Economics',
    short:
      'Export Purchase Order (PO) shipment deadline. Compare projected pieces before cutoff against PO target quantity to classify risk as ON_TRACK, AT_RISK, or LATE.',
  },
  {
    key: 'fob',
    term: 'FOB Value Protected & Air Freight Avoided',
    category: 'Export & Payroll Economics',
    short:
      'Free On Board export revenue safeguarded by recovering lost units, plus air-freight penalty avoided when a delayed sea shipment is saved before vessel cutoff.',
  },
  {
    key: 'unitLabourCost',
    term: 'Unit Labour Cost',
    category: 'Export & Payroll Economics',
    short:
      'Total shift operator payroll (base + allowances + incentives) divided by pieces produced during the shift. Higher output lowers cost per garment.',
  },
  {
    key: 'basePay',
    term: 'Base Pay',
    category: 'Export & Payroll Economics',
    short:
      'Guaranteed daily shift wage paid to each present operator regardless of line bottlenecks.',
  },
  {
    key: 'attendanceBonus',
    term: 'Attendance Bonus',
    category: 'Export & Payroll Economics',
    short:
      'Daily attendance incentive earned when the operator reports to work on shift.',
  },
  {
    key: 'teamIncentive',
    term: 'Team Incentive',
    category: 'Export & Payroll Economics',
    short:
      'Piece-rate/efficiency bonus shared across present line operators once shift output clears the factory efficiency threshold.',
  },
];

export const GLOSSARY_BY_KEY = Object.fromEntries(
  GLOSSARY.map((entry) => [entry.key, entry])
);

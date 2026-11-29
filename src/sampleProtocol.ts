// A fixed protocol for the fictional sample case, so the on-device spike can run without any cloud call.
import type { Matter, Protocol } from './lib/types';

export const sampleProtocol: Protocol = {
  global_date_from: '2025-01-01',
  global_date_to: '2026-06-30',
  hot_indicators: [
    'instruction to work before clocking in or after clocking out',
    'instruction to skip or work through meal or rest breaks',
    'editing or rounding punches to the scheduled time',
    'linking discipline or termination to the HR complaint',
    'telling the employee to keep complaints confidential or not to write things down',
  ],
  categories: [
    { id: 'R1', request_no: '1', label: 'Schedules and time records', definition: 'Work schedules, time records, timecards, punch records, pay stubs, or changes to start times.', include: ['schedule for next week', 'my timecard shows 40 hours'], exclude: ['school pickup times'], key_terms: ['schedule', 'timecard', 'punch', 'pay stub', 'hours', 'start', 'shift', 'clock'], date_from: '2025-01-01', date_to: '2026-06-30' },
    { id: 'R2', request_no: '2', label: 'Work before or after the shift', definition: 'Communications about work done before clocking in or after clocking out.', include: ['loading before clock-in', 'finish the count after you clock out'], exclude: ['carpool plans for a soccer game'], key_terms: ['early', 'before clock', 'clock in', 'clocked out', 'loaded', 'trucks', 'set up'], date_from: '2025-01-01', date_to: '2026-06-30' },
    { id: 'R3', request_no: '3', label: 'Meal and rest breaks', definition: 'Communications about meal periods or rest breaks, including missed or shortened breaks.', include: ['skip lunch today', 'worked through breaks'], exclude: ['lunch plans with a friend'], key_terms: ['break', 'lunch', 'meal', 'rest'], date_from: '2025-01-01', date_to: '2026-06-30' },
    { id: 'R4', request_no: '4', label: 'Complaints to the employer', definition: 'Communications in which the worker complained to managers or HR about wages, hours, breaks or conditions, and the responses.', include: ['complaint about unpaid time', 'follow-up on my complaint'], exclude: ['complaining to family about the weather'], key_terms: ['complaint', 'hr', 'report', 'concerns'], date_from: '2025-01-01', date_to: '2026-06-30' },
    { id: 'R5', request_no: '5', label: 'Discipline and termination', definition: 'Communications about the worker\'s discipline, written warnings, termination, or final pay.', include: ['written warning', 'termination approved'], exclude: [], key_terms: ['warning', 'termination', 'terminated', 'let you go', 'final paycheck', 'separation'], date_from: '2025-01-01', date_to: '2026-06-30' },
  ],
};

export const sampleMatter: Matter = {
  name: 'Reyes v. Quillfield Distribution (fictional sample)',
  counselNames: ['Priya Shah', 'Tom Okafor'],
  counselDomains: ['corvane-law.example'],
  hiddenNames: ['Dana Reyes', 'Quillfield Distribution', 'Kevin Brandt', 'Lena Ortiz', 'Gail Mercer'],
  requests: '',
  issues: '',
  isSample: true,
};

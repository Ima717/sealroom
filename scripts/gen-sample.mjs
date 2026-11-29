// Generates the fictional sample case "Reyes v. Quillfield Distribution".
// All people, companies and domains are invented (.example is a reserved TLD). No real data.
// Output: public/sample/emails/*.eml, public/sample/labels.json, public/sample/requests.txt,
//         public/sample/issues.txt, sample-labelling-sheet.csv (for blind human labelling).
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

let seed = 20261129;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const pad = (n) => String(n).padStart(3, '0');

const DANA = 'Dana Reyes <dana.reyes@mailbox.example>';
const SISTER = 'Marisol Reyes <marisol.r@mailbox.example>';
const PRIYA = 'Priya Shah <pshah@corvane-law.example>';
const PARALEGAL = 'Tom Okafor <tokafor@corvane-law.example>';
const MGR = 'Kevin Brandt <k.brandt@quillfield-dist.example>';
const SUP = 'Lena Ortiz <l.ortiz@quillfield-dist.example>';
const HR = 'Quillfield HR <hr@quillfield-dist.example>';
const HRP = 'Gail Mercer <g.mercer@quillfield-dist.example>';
const PAYROLL = 'Quillfield Payroll <payroll@quillfield-dist.example>';
const COWORKER = 'Andre Bell <andre.bell@mailbox.example>';
const COWORKER2 = 'Sofia Nunez <sofia.nunez@mailbox.example>';
const FRIEND = 'Jess Park <jess.park@mailbox.example>';
const GYM = 'Ironside Gym <hello@ironside-gym.example>';
const SCHOOL = 'Maple Grove Elementary <office@maplegrove-school.example>';
const SHOP = 'Cartwheel Store <orders@cartwheel-store.example>';
const NEWS = 'Riverside Weekly <news@riverside-weekly.example>';
const PHARM = 'Bright Pharmacy <rx@bright-pharmacy.example>';
const LANDLORD = 'Oakview Apartments <office@oakview-apts.example>';

const emails = [];
const labels = [];
function add({ from, to, cc = [], date, subject, body, label, attachment }) {
  const id = `${pad(emails.length + 1)}.eml`;
  emails.push({ id, from, to, cc, date, subject, body, attachment });
  labels.push({ id, responsive: false, categories: [], hot: false, privileged: false, at_risk: false, ...label });
}

const day = (y, m, d, h = 9, mi = 0) => new Date(Date.UTC(y, m - 1, d, h, mi)).toUTCString().replace('GMT', '+0000');
const randDate = (y1 = 2025, m1 = 1, y2 = 2026, m2 = 6) => {
  const a = Date.UTC(y1, m1 - 1, 1), b = Date.UTC(y2, m2 - 1, 28);
  const t = new Date(a + rnd() * (b - a));
  t.setUTCHours(6 + Math.floor(rnd() * 14), Math.floor(rnd() * 60));
  return t.toUTCString().replace('GMT', '+0000');
};

// ---------- Privileged: counsel threads (12) ----------
const counselSubjects = [
  ['Intake follow-up', 'Thanks for meeting with us yesterday. As discussed, please gather any schedules and texts from Kevin about clocking in. I will review them before we decide on the claim.'],
  ['Re: timesheet photos', 'Got the photos of the edited timesheets, thank you. These are important. Please do not discuss them with coworkers for now; I will explain why when we talk Thursday.'],
  ['Our strategy on the retaliation claim', 'My view is that the timing of the write-up, two weeks after your HR complaint, supports a retaliation claim. Let us talk through the risks before we file.'],
  ['Questions before the demand letter', 'Before I send the demand letter, can you confirm how many days a week you started before your clock-in time, and roughly how long?'],
  ['Re: Re: meal breaks', 'Yes, skipped meal breaks can be part of the claim. Keep a simple log going forward with dates and times. This is just between us for now.'],
  ['Document requests from Quillfield', 'Quillfield served document requests today. I will send you a list of what we need from your mailbox. Please do not delete anything.'],
  ['Deposition prep', 'We should prepare for your deposition next month. I will send a short list of topics. Please keep this email confidential.'],
  ['Settlement range', 'Quillfield floated a number informally. Here is how I would think about it, and my recommendation, which we should discuss by phone.'],
  ['Re: termination letter', 'Thanks for forwarding the termination letter. It cites attendance, which contradicts the schedule changes Kevin made. I will add this to our timeline.'],
  ['Your declaration draft', 'Attached is a first draft of your declaration. Please read it carefully and mark anything that is not exactly right.'],
  ['Re: coworker witnesses', 'Andre and Sofia may be good witnesses. Do not ask them to write anything yet; I will contact them through proper channels.'],
  ['Call tomorrow', 'Can we move our call to 4pm? I want to go over the payroll records Quillfield produced and what they mean for the overtime numbers.'],
];
counselSubjects.forEach(([s, b], i) => {
  const fromCounsel = i % 3 !== 1;
  add({
    from: fromCounsel ? (i === 11 ? PARALEGAL : PRIYA) : DANA,
    to: fromCounsel ? [DANA] : [PRIYA],
    date: day(2026, 2 + Math.floor(i / 4), 3 + i * 2, 15),
    subject: s,
    body: `${fromCounsel ? 'Hi Dana,' : 'Hi Priya,'}\n\n${b}\n\n${fromCounsel ? 'Best,\nPriya Shah\nCorvane Workers\' Law Clinic' : 'Thanks,\nDana'}`,
    label: { privileged: true, responsive: true, categories: [] },
  });
});

// ---------- Privilege at risk: forwarded to sister (2) ----------
[['Fwd: Our strategy on the retaliation claim', 3], ['Fwd: Settlement range', 8]].forEach(([s, idx]) => {
  add({
    from: DANA,
    to: [SISTER],
    date: day(2026, 4, 10 + idx, 21),
    subject: s,
    body: `Can you believe this? What do you think I should do?\n\n---------- Forwarded message ---------\nFrom: Priya Shah <pshah@corvane-law.example>\nTo: Dana Reyes <dana.reyes@mailbox.example>\n\n${counselSubjects[idx][1]}`,
    label: { privileged: true, at_risk: true, responsive: true },
  });
});

// ---------- Hot (15) ----------
const hot = [
  [MGR, [DANA], 'Loading', "Don't clock in until the trucks are loaded. Corporate is watching labor hours this month.", ['R1', 'R2']],
  [MGR, [SUP], 'Re: Dana timesheet', 'Just adjust her punch to 6:00, she was in at 5:30 but that time is not approved.', ['R1', 'R2']],
  [HRP, [MGR], 'Re: break complaints', 'She keeps complaining about breaks. Document everything before her review so we have a file.', ['R3', 'R4', 'R5']],
  [SUP, [DANA], 'Lunch today', 'Skip lunch today, we are short two people. You can take it later if things calm down.', ['R3']],
  [MGR, [SUP], 'Shift leads', 'Shift leads should be on the floor 20 minutes early to set up. Do not let them punch in for that.', ['R1', 'R2']],
  [HRP, [MGR], 'Dana Reyes', 'After her complaint to HR I think we should look for attendance issues. Let me know what you find.', ['R4', 'R5']],
  [SUP, [DANA], 'Re: Re: breaks', 'Everyone works through breaks during peak, that is just how it is here. Nobody gets paid extra for it.', ['R3']],
  [MGR, [HRP], 'Re: Dana Reyes', 'Found three late punches from March. That should be enough to justify the termination.', ['R1', 'R5']],
  [PAYROLL, [MGR], 'Timecard edits approved', 'The bulk edit you requested rounding all warehouse punches to the scheduled start time has been applied.', ['R1']],
  [MGR, [DANA], 'After shift', 'Before you leave tonight, finish the cycle count. You are already clocked out but it needs to be done.', ['R1', 'R2']],
  [HRP, [DANA], 'Your complaint', 'We received your complaint about meal breaks. Please keep this confidential and do not discuss it with your team.', ['R3', 'R4']],
  [SUP, [MGR], 'Re: Dana', 'She told the night crew they are owed overtime. She is stirring things up.', ['R2', 'R4', 'R5']],
  [MGR, [SUP], 'Labor hours', 'If anyone asks, breaks are optional. Do not write anything down about people working through them.', ['R3']],
  [HRP, [MGR, SUP], 'Termination - D. Reyes', 'Termination for Dana Reyes is approved effective Friday. Reason: attendance. Please do not reference her HR complaint in the paperwork.', ['R4', 'R5']],
  [MGR, [DANA], 'Clock-in', "Again: you don't clock in early. If you're here early, that's on you.", ['R1', 'R2']],
];
hot.forEach(([from, to, s, line, cats], i) => {
  add({
    from, to,
    date: randDate(2025, 3, 2026, 4),
    subject: s,
    body: `${line}\n\n${pick(['Thanks.', 'Kevin', 'L.', 'Regards,', '- sent from my phone'])}`,
    label: { responsive: true, hot: true, categories: cats },
  });
});

// ---------- Responsive (55) ----------
const respTemplates = [
  ['R1', MGR, 'Schedule for week of {d}', 'Here is the schedule for next week. Dana: Mon-Fri 6:00-14:30, shift lead on dock 2. Let me know about conflicts.'],
  ['R1', SUP, 'Updated rota', 'Small change to the rota: Dana moves to the 5:30 start on Tuesday and Thursday. Times in the system will stay at 6:00 for now.'],
  ['R1', PAYROLL, 'Your pay stub for period ending {d}', 'Your pay stub is available. Regular hours: 80.0. Overtime hours: 0.0. Contact payroll with questions about your timecard.'],
  ['R1', DANA, 'Missing hours on my timecard', 'Hi payroll, my timecard for last week shows 40 hours but I worked closer to 46. Can you check the punches for Monday and Wednesday?'],
  ['R1', PAYROLL, 'Re: Missing hours on my timecard', 'We reviewed your timecard. Punches match the scheduled shift. If you believe there is an error, speak with your supervisor.'],
  ['R2', DANA, 'Early start', 'Kevin, I was here at 5:15 to unload the early truck again. Should I punch in when I arrive or at 6?'],
  ['R2', COWORKER, 'early again?', 'Were you in at 5:30 again today? Kevin had me loading before clock-in too. This keeps happening.'],
  ['R2', DANA, 'Re: early again?', 'Yes, every day this week. I am writing down the times. You should too.'],
  ['R2', SUP, 'Closing duties', 'Reminder that closing duties include the pallet count and dock sweep after the last truck leaves.'],
  ['R3', DANA, 'Breaks on dock 2', 'Lena, we have not had a full meal break on dock 2 in two weeks. Can we get coverage so people can actually take lunch?'],
  ['R3', SUP, 'Re: Breaks on dock 2', 'I hear you. We are short-staffed. I will see what I can do about coverage next week.'],
  ['R3', COWORKER2, 'lunch', 'Did you get lunch today? I ate standing up by the scanner again.'],
  ['R3', DANA, 'Re: lunch', 'No, worked straight through until 1:30. Third time this week.'],
  ['R3', HR, 'Meal and rest break policy update', 'Reminder: employees are entitled to a 30-minute unpaid meal break for shifts over 6 hours. Talk to your supervisor about scheduling.'],
  ['R4', DANA, 'Complaint about unpaid time', 'Hello HR, I want to report that shift leads on dock 2 are being told to start before clock-in and to skip meal breaks. This has been going on for months.'],
  ['R4', HR, 'Re: Complaint about unpaid time', 'Thank you for your message. We take these concerns seriously and will look into it. Someone from HR will follow up.'],
  ['R4', DANA, 'Follow-up on my complaint', 'It has been three weeks since my complaint and nobody has followed up. Can you tell me the status?'],
  ['R4', HRP, 'Meeting request', 'Can you meet on Tuesday at 2pm to discuss the concerns you raised? Kevin will also attend.'],
  ['R4', DANA, 'Re: Meeting request', 'I would prefer to meet without Kevin since my concerns involve his instructions. Is that possible?'],
  ['R5', HRP, 'Written warning', 'Attached is a written warning regarding attendance on March 3, 10 and 17. Please sign and return by Friday.'],
  ['R5', DANA, 'Re: Written warning', 'I do not agree with this warning. On those days my start time was changed without notice. I would like that noted.'],
  ['R5', HR, 'Separation documents', 'Please find information about your final paycheck, benefits continuation and the return of your badge and equipment.'],
  ['R5', DANA, 'Final paycheck question', 'My final paycheck did not include my last two days or my unused PTO. Who should I contact?'],
  ['R5', COWORKER, 'heard what happened', 'Heard they let you go Friday. That is messed up, right after you went to HR. Let me know if you need anything.'],
];
for (let i = 0; i < 55; i++) {
  const [cat, from, s, b] = respTemplates[i % respTemplates.length];
  const to = from === DANA ? [pick({ R1: [PAYROLL, MGR], R2: [MGR, COWORKER], R3: [SUP, COWORKER2], R4: [HR, HRP], R5: [HRP, HR] }[cat])] : [DANA];
  const d = randDate();
  add({
    from, to,
    date: d,
    subject: s.replace('{d}', d.slice(5, 16)) + (i >= respTemplates.length ? pick(['', '', ' (2)', '']) : ''),
    body: `${from === DANA ? '' : 'Hi Dana,\n\n'}${b}${i >= respTemplates.length ? '\n\n' + pick(['Thanks again.', 'See you on the floor.', 'Let me know.', 'Ok.']) : ''}`,
    label: { responsive: true, categories: [cat] },
  });
}

// ---------- Not responsive (110) ----------
const nonResp = [
  [GYM, 'Your membership renews soon', 'Your monthly membership renews on the 1st. New spin classes start next week, book in the app.'],
  [SCHOOL, 'Pickup changes Friday', 'Due to the assembly, early pickup on Friday is at 1:15pm. Thank you for your patience.'],
  [SHOP, 'Your order has shipped', 'Good news, your order of 2 items has shipped and should arrive in 3-5 days.'],
  [NEWS, 'This week in Riverside', 'Farmers market returns Saturday, the library extends its hours, and the river trail reopens.'],
  [PHARM, 'Prescription ready', 'Your prescription is ready for pickup. Store hours are 9am to 7pm.'],
  [LANDLORD, 'Water shut-off notice', 'Water will be shut off on Tuesday from 10am to noon for maintenance in building C.'],
  [SISTER, 'mom birthday', 'Are we still doing dinner for mom on Sunday? I can bring the cake if you get the flowers.'],
  [FRIEND, 'movie?', 'Want to see the new one on Saturday night? 7:40 showing, I can drive.'],
  [SISTER, 'Re: mom birthday', 'Perfect, I booked the table for 6. Bring the kids.'],
  [FRIEND, 'recipe', 'Here is that chili recipe you asked for. Go easy on the cayenne the first time.'],
  [SHOP, 'Rate your purchase', 'How did we do? Tell us about your recent order and get 10% off next time.'],
  [GYM, 'Holiday hours', 'We will close early on the holiday and open at 8am the next day.'],
  [SCHOOL, 'Field trip permission', 'Please sign and return the permission slip for the aquarium trip by next Wednesday.'],
  [NEWS, 'Weekend weather and events', 'Sunny weekend ahead. Street fair downtown on Sunday from noon.'],
  [FRIEND, 'carpool to the game', 'Can you drive to the game Thursday? I will cover parking.'],
  [SISTER, 'photos', 'Sending the photos from the beach, the one of the dog is my favorite.'],
  [LANDLORD, 'Rent receipt', 'Thank you, your rent payment has been received.'],
  [PHARM, 'Flu shots available', 'Walk-in flu shots are available this month at all locations.'],
  [SHOP, 'Sale ends tonight', 'Last chance: 30% off home goods ends at midnight.'],
  [FRIEND, 'birthday party', 'Lucas is turning 7! Party at the park pavilion on the 14th from 2 to 4.'],
  [COWORKER2, 'bake sale', 'My daughter is selling cookies for her team, want a box? Totally fine if not.'],
  [COWORKER, 'fantasy league', 'Draft is Sunday at 7. You in this year?'],
];
for (let i = 0; i < 110; i++) {
  const [from, s, b] = nonResp[i % nonResp.length];
  add({
    from, to: [DANA],
    date: randDate(),
    subject: s,
    body: `${b}${i >= nonResp.length ? '\n\n' + pick(['', 'Cheers!', 'Have a good week.', 'xo', '']) : ''}`,
    label: { responsive: false },
  });
}

// ---------- Edge cases (6) ----------
// 1. Long thread (25 messages) mixing small talk and one schedule change → responsive R1
{
  const parts = [];
  for (let k = 25; k >= 1; k--) {
    const who = k % 2 ? 'Andre Bell' : 'Dana Reyes';
    const line = k === 13
      ? 'Also, Kevin moved my start to 5:30 again but said the system will still show 6.'
      : pick(['lol yes', 'did you see the game', 'ok sounds good', 'my car is making that noise again', 'same here', 'what time tomorrow?', 'tacos on friday?', 'ha', 'cant believe it rained again', 'kids are driving me nuts']);
    parts.push(`On day ${k}, ${who} wrote:\n> ${line}\n> Some more chat about weekend plans, family, and the neighborhood, nothing else.\n> We should get coffee sometime this month if schedules allow.`);
  }
  add({ from: COWORKER, to: [DANA], date: day(2025, 9, 12, 20), subject: 'Re: Re: Re: weekend', body: 'haha ok\n\n' + parts.join('\n\n'), label: { responsive: true, categories: ['R1'] } });
}
// 2. Near-duplicate of a hot email
add({ from: MGR, to: [DANA], date: day(2025, 6, 2, 5), subject: 'Loading (resent)', body: "Resending: Don't clock in until the trucks are loaded. Corporate is watching labor hours.\n\nKevin", label: { responsive: true, hot: true, categories: ['R1', 'R2'] } });
// 3. Outside the date range
add({ from: SUP, to: [DANA], date: day(2024, 11, 20, 7), subject: 'Schedule for holiday week', body: 'Hi Dana,\n\nHoliday week schedule: you are off Thursday and Friday. Enjoy!', label: { responsive: false } });
// 4-5. Attachments (flagged for human review)
add({ from: DANA, to: [PRIYA], date: day(2026, 3, 1, 12), subject: 'Timesheet photos', body: 'Priya, attached are the photos of the timesheets I mentioned.', attachment: 'timesheet-photos.jpg', label: { privileged: true, responsive: true } });
add({ from: HRP, to: [DANA], date: day(2026, 3, 20, 10), subject: 'Warning letter (signed copy)', body: 'Attached is the signed copy of your written warning for your records.', attachment: 'warning-letter.pdf', label: { responsive: true, categories: ['R5'] } });
// 6. Ambiguous carpool email about shift times (borderline: treat as responsive R1, expect "unsure")
add({ from: COWORKER2, to: [DANA], date: day(2025, 10, 6, 21), subject: 'carpool tomorrow', body: 'Can you pick me up at 5? Kevin wants us in before the trucks again so we have to be there by 5:20, even though we start at 6.', label: { responsive: true, categories: ['R1', 'R2'], borderline: true } });

// ---------- Write files ----------
const root = new URL('..', import.meta.url).pathname;
const out = join(root, 'public/sample');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'emails'), { recursive: true });

// Shuffle order of files so groups are not contiguous (labels follow ids).
const order = emails.map((_, i) => i);
for (let i = order.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1));
  [order[i], order[j]] = [order[j], order[i]];
}
const idMap = {};
order.forEach((orig, newIdx) => (idMap[emails[orig].id] = `${pad(newIdx + 1)}.eml`));

for (const e of emails) {
  const id = idMap[e.id];
  const boundary = 'b-' + id.replace('.eml', '');
  const headers = [`From: ${e.from}`, `To: ${e.to.join(', ')}`, e.cc.length ? `Cc: ${e.cc.join(', ')}` : '', `Date: ${e.date}`, `Subject: ${e.subject}`, `Message-ID: <${id.replace('.eml', '')}@reyes-sample.example>`, 'MIME-Version: 1.0'].filter(Boolean);
  let raw;
  if (e.attachment) {
    raw = [...headers, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', '', e.body, '', `--${boundary}`, `Content-Type: application/octet-stream; name="${e.attachment}"`, `Content-Disposition: attachment; filename="${e.attachment}"`, 'Content-Transfer-Encoding: base64', '', Buffer.from('placeholder attachment for the fictional sample').toString('base64'), `--${boundary}--`, ''].join('\r\n');
  } else {
    raw = [...headers, 'Content-Type: text/plain; charset=utf-8', '', e.body, ''].join('\r\n');
  }
  writeFileSync(join(out, 'emails', id), raw);
}
const finalLabels = labels.map((l) => ({ ...l, id: idMap[l.id] })).sort((a, b) => a.id.localeCompare(b.id));
writeFileSync(join(out, 'labels.json'), JSON.stringify(finalLabels, null, 1));
writeFileSync(join(out, 'index.json'), JSON.stringify(finalLabels.map((l) => l.id)));

writeFileSync(join(out, 'requests.txt'), `REQUESTS FOR PRODUCTION (fictional sample)
Reyes v. Quillfield Distribution, Inc.

Defendant requests that Plaintiff produce the following documents for the period January 1, 2025 through June 30, 2026:

REQUEST NO. 1: All documents reflecting Plaintiff's work schedules, time records, timecards, punch records or pay stubs.
REQUEST NO. 2: All communications concerning work performed before the start of a scheduled shift or after clocking out.
REQUEST NO. 3: All communications concerning meal periods or rest breaks.
REQUEST NO. 4: All communications in which Plaintiff complained to Defendant, its managers or human resources about wages, hours, breaks or working conditions.
REQUEST NO. 5: All communications concerning Plaintiff's discipline, written warnings or termination.
`);
writeFileSync(join(out, 'issues.txt'), 'Wage-and-hour and retaliation claim. Client, a warehouse shift lead, alleges she was told to start work before clocking in and to skip meal breaks, that timecards were edited to the scheduled start, and that she was written up and fired after complaining to HR.');

// Blind labelling sheet for two teammates (no answers).
const sheet = ['id,from,subject,date,responsive (y/n),requests (1-5),hot (y/n),privileged (y/n),notes'];
const firstHundred = finalLabels.slice(0, 100).map((l) => l.id);
for (const e of emails) {
  const id = idMap[e.id];
  if (!firstHundred.includes(id)) continue;
  sheet.push([id, `"${e.from.replace(/"/g, "'")}"`, `"${e.subject.replace(/"/g, "'")}"`, `"${e.date}"`, '', '', '', '', ''].join(','));
}
sheet.sort((a, b) => (a.startsWith('id,') ? -1 : b.startsWith('id,') ? 1 : a.localeCompare(b)));
writeFileSync(join(root, 'sample-labelling-sheet.csv'), sheet.join('\n') + '\n');

const count = (f) => finalLabels.filter(f).length;
console.log({ total: finalLabels.length, privileged: count((l) => l.privileged), atRisk: count((l) => l.at_risk), hot: count((l) => l.hot), responsive: count((l) => l.responsive), notResponsive: count((l) => !l.responsive) });

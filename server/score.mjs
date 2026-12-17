export function scoreLead(lead, campaign) {
  let score = 0;
  const reasons = [];
  if (Array.isArray(campaign?.services) && campaign.services.includes(lead.service)) {
    score += 40; reasons.push('Selected a listed service (+40)');
  }
  const timePoints = {'this-week':30,'this-month':22,'later':10};
  const timeNames = {'this-week':'Needs help this week','this-month':'Needs help this month','later':'Planning ahead'};
  if (Object.hasOwn(timePoints, lead.timeline)) {
    score += timePoints[lead.timeline]; reasons.push(timeNames[lead.timeline]+' (+'+timePoints[lead.timeline]+')');
  } else reasons.push('Timing not specified (+0)');
  if (typeof lead.budget==='string' && lead.budget.trim() && !/^(?:not sure|unsure|prefer not to say|unknown|undecided)$/i.test(lead.budget.trim())) {
    score += 10; reasons.push('Shared a budget (+10)');
  }
  const details = typeof lead.message==='string' ? lead.message.trim() : '';
  if (details.length>=35) {score += 10; reasons.push('Included project details (+10)');}
  const answers = lead.answers && typeof lead.answers==='object' ? lead.answers : {};
  if (Array.isArray(campaign?.questions) && campaign.questions.some(q=>q.options?.includes(answers[q.id]))) {
    score += 10; reasons.push('Answered a qualifying question (+10)');
  }
  return {score,reasons};
}

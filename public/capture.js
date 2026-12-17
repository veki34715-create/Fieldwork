const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const preview = query.get('preview') === '1';
const fields = new Map();
const emailPattern = /^[^@\s]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu;
const timeline = [
  ['this-week', 'This week'],
  ['this-month', 'This month'],
  ['later', 'Later'],
  ['unsure', 'Not sure yet'],
];

let formData;
let endpoint;
let step = 'project';
let sending = false;
let unavailable = false;
let actionLabel = 'Send request';

function tag(name, text, className) {
  const element = document.createElement(name);
  if (text) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function readChoices(raw) {
  return Array.isArray(raw)
    ? [...new Set(raw.filter((choice) => typeof choice === 'string' && choice.trim()))].slice(0, 5)
    : [];
}

function inputField(group, id, labelText, options = {}) {
  const idPrefix = `field-${id}`;
  const wrap = tag('div', '', 'capture-field');
  const label = tag('label', labelText);
  label.htmlFor = idPrefix;
  if (!options.required) label.append(tag('span', ' (optional)', 'capture-optional'));
  let input;
  if (options.choices) {
    input = tag('select');
    input.append(new Option(options.emptyText || 'Select an option', ''));
    for (const [value, text] of options.choices) input.append(new Option(text, value));
  } else if (options.multiline) {
    input = tag('textarea');
    input.rows = 3;
  } else {
    input = tag('input');
    input.type = options.type || 'text';
  }

  input.id = idPrefix;
  input.name = id;
  input.required = Boolean(options.required);
  if (options.maxLength) input.maxLength = options.maxLength;
  if (options.placeholder) input.placeholder = options.placeholder;
  if (options.autocomplete) input.autocomplete = options.autocomplete;

  const error = tag('p', '', 'capture-field-error');
  error.id = `${idPrefix}-error`;
  error.hidden = true;
  input.setAttribute('aria-describedby', error.id);
  wrap.append(label, input, error);
  group.append(wrap);
  fields.set(id, { input, error, options });
  const evt = options.choices ? 'change' : 'input';
  input.addEventListener(evt, () => {
    if (input.hasAttribute('aria-invalid')) validateField(id);
  });
}

function consentField(business) {
  const wrap = tag('div', '', 'capture-consent');
  const label = tag('label');
  label.htmlFor = 'field-consent';
  const input = tag('input');
  input.id = 'field-consent';
  input.name = 'consent';
  input.type = 'checkbox';
  input.required = true;
  const note = tag('p', 'Only about this request, not a marketing subscription. Share only information relevant to this project.', 'capture-consent-note');
  note.id = 'field-consent-note';
  const error = tag('p', '', 'capture-field-error');
  error.id = 'field-consent-error';
  error.hidden = true;
  input.setAttribute('aria-describedby', `${note.id} ${error.id}`);
  label.append(input, tag('span', `I agree that ${business} may contact me about this request.`));
  wrap.append(label, note, error);
  $('consent-fields').append(wrap);
  fields.set('consent', { input, error, options: { required: true } });
  input.addEventListener('change', () => validateField('consent'));
}

function validateField(id) {
  const { input, error, options } = fields.get(id);
  const value = input.value.trim();
  let message = '';
  if (id === 'consent' && !input.checked) message = 'Confirm that the business may reply to your request.';
  else if (id === 'service' && !value) message = 'Choose a service.';
  else if (id === 'name' && !value) message = 'Enter your name.';
  else if (id === 'email' && (!value || !input.validity.valid || !emailPattern.test(value) || value.split('@')[0].length > 64)) message = 'Enter an email address like name@example.com.';
  else if (/[\u0000-\u0008\u000B-\u001F\u007F]/u.test(value.replace(/\r\n?/gu, '\n'))) message = 'Use plain text without special control characters.';
  else if (options.maxLength && value.length > options.maxLength) message = `Use no more than ${options.maxLength} characters.`;
  else if (options.choices && value && !options.choices.some(([choice]) => choice === value)) message = 'Choose one of the listed options.';

  error.hidden = !message;
  error.textContent = message;
  if (message) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  return !message;
}

function validate(group) {
  const ids = group === 'project'
    ? [...fields.keys()].filter((id) => id !== 'name' && id !== 'email' && id !== 'consent')
    : ['name', 'email', 'consent'];
  const invalid = ids.filter((id) => !validateField(id));
  if (invalid.length) fields.get(invalid[0]).input.focus();
  return invalid.length === 0;
}

function showError(message = '') {
  $('request-error').hidden = !message;
  $('request-error').textContent = message;
}

function setStep(next, focus = true) {
  step = next;
  $('step-project').hidden = next !== 'project';
  $('step-contact').hidden = next !== 'contact';
  $('progress-project').removeAttribute('aria-current');
  $('progress-contact').removeAttribute('aria-current');
  $(`progress-${next}`).setAttribute('aria-current', 'step');
  showError();
  if (focus) $(`${next}-title`).focus();
}

function setSubmitLabel(text, symbol = '→') {
  const icon = tag('span', symbol);
  icon.setAttribute('aria-hidden', 'true');
  $('request-submit').replaceChildren(document.createTextNode(text + ' '));
  if (symbol) $('request-submit').append(icon);
}

function showReceipt(duplicate = false) {
  $('request-form').hidden = true;
  $('request-receipt').hidden = false;
  $('receipt-label').textContent = preview ? 'Preview complete' : formData.demo ? 'Demo confirmation' : 'Confirmation';
  $('receipt-title').textContent = preview ? 'That’s the whole form.' : duplicate ? 'Already received.' : formData.demo ? 'Demo request received.' : 'Request received.';
  $('receipt-description').textContent = preview
    ? 'No details were saved or sent. On the live form, visitors will see a confirmation after the request is received.'
    : formData.demo
      ? 'This request is only in the demo workspace. No email was sent.'
      : duplicate
        ? `${formData.business} already has your request. There’s no need to send it again.`
        : `Your request is now with ${formData.business}. They can reply at the email address you entered.`;
  $('preview-restart').hidden = !preview;
  $('request-form').reset();
  $('request-receipt').focus();
}

function unavailableState(message, retry = false) {
  const notice = $('form-load');
  notice.hidden = false;
  notice.replaceChildren(tag('strong', 'Request form unavailable'), tag('p', message));
  if (retry) {
    const button = tag('button', 'Try again', 'capture-back');
    button.type = 'button';
    button.addEventListener('click', startup);
    notice.append(button);
  }
  $('form-shell').hidden = true;
}

function textValue(id) {
  return fields.get(id)?.input.value.trim() || '';
}

function attribution() {
  const tracking = {};
  for (const key of ['source', 'medium', 'campaign']) {
    const term = query.get(`utm_${key}`)?.trim();
    // Discard unexpected text rather than storing arbitrary URLs or contact details.
    if (term && term.length <= 100 && /^[\p{L}\p{N} _.-]+$/u.test(term)) tracking[key] = term;
  }
  return tracking;
}

function payload() {
  const answers = Object.fromEntries(formData.questions
    .map(({ id }) => [id, textValue(`question-${id}`)])
    .filter(([, answer]) => answer));

  const data = {
    name: textValue('name'),
    email: textValue('email'),
    service: textValue('service'),
    timeline: textValue('timeline') || 'unsure',
    consent: fields.get('consent').input.checked,
    website: $('request-website').value,
  };
  if (textValue('budget')) data.budget = textValue('budget');
  if (textValue('message')) data.message = textValue('message');
  if (Object.keys(answers).length) data.answers = answers;
  const tracking = attribution();
  if (Object.keys(tracking).length) data.tracking = tracking;
  return data;
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...options.headers },
    method: options.method || 'GET',
    body: options.body,
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, ok: response.ok, body };
}

function submitError(status) {
  if (status === 404 || status === 410) {
    unavailable = true;
    return 'This form is no longer accepting requests. Contact the business directly to continue.';
  }
  if (status === 429) return 'Too many attempts. Wait a minute before trying again.';
  if (status === 400 || status === 409 || status === 422) return 'The request could not be accepted. Check your answers or reload if the form has changed.';
  if (status === 413) return 'Your request is too long. Go back and shorten your project details.';
  if (status === 401 || status === 403) return 'This page cannot submit a request. Open the business’s original form link and try again.';
  return 'We couldn’t confirm your request. You can retry with the same details.';
}

async function submit(event) {
  event.preventDefault();
  if (sending || unavailable) return;
  if (step === 'project') {
    forward();
    return;
  }
  if (!validate('contact')) return;
  if (preview) {
    showReceipt();
    return;
  }
  sending = true;
  $('request-submit').disabled = true;
  $('request-back').disabled = true;
  setSubmitLabel('Sending…', '');
  showError();
  try {
    const result = await request(`${endpoint}/leads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload()),
    });
    if (result.ok && result.body?.ok === true) showReceipt(result.body.duplicate === true);
    else showError(submitError(result.status));
  } catch {
    showError(submitError(0));
  } finally {
    sending = false;
    $('request-submit').disabled = unavailable;
    $('request-back').disabled = false;
    setSubmitLabel(actionLabel);
  }
}

function forward() {
  if (validate('project')) setStep('contact');
}

function projectFields(form) {
  const group = $('project-fields');
  if (form.services.length) inputField(group, 'service', 'Service', {
    choices: form.services.map((value) => [value, value]),
    emptyText: 'Choose a service', required: true,
  });
  inputField(group, 'timeline', 'Timing', { choices: timeline, emptyText: 'Choose a timeframe' });
  form.questions.forEach(({ id, label, options }) => inputField(group, `question-${id}`, label, {
    choices: options.map((value) => [value, value]),
  }));
  inputField(group, 'budget', 'Budget', {
    maxLength: 80, placeholder: 'For example, €500–€1,000',
  });
  inputField(group, 'message', 'Project details', {
    multiline: true, maxLength: 1000, placeholder: 'Anything that would help the business understand what you need.',
  });
}

function populate(form) {
  const business = typeof form.business === 'string' && form.business.trim() ? form.business : 'the receiving business';
  const questions = [];
  if (Array.isArray(form.questions)) {
    for (const question of form.questions.slice(0, 2)) {
      if (!question || typeof question.id !== 'string' || !/^[a-zA-Z0-9_-]{1,48}$/.test(question.id) || questions.some(({ id }) => id === question.id) || typeof question.label !== 'string' || !question.label.trim()) continue;
      const options = readChoices(question.options);
      if (options.length >= 2) questions.push({ ...question, options });
    }
  }
  formData = { business, demo: form.demo === true, services: readChoices(form.services), questions };
  const headline = typeof form.headline === 'string' && form.headline.trim() ? form.headline : 'Request a quote';
  document.title = `${headline} | Fieldwork`;
  $('form-business').textContent = business;
  $('form-title').textContent = headline;
  if (typeof form.description === 'string' && form.description.trim()) $('form-description').textContent = form.description;
  if (preview || formData.demo) {
    $('form-preview').hidden = false;
    if (!preview) {
      $('form-preview').replaceChildren(
        tag('strong', 'Demo workspace'),
        tag('p', 'Requests are saved only in the demo workspace. Use example contact details.'),
      );
    }
    $('form-data-note').textContent = preview
      ? 'This preview won’t send or save your details.'
      : 'Use sample contact details in this demo.';
  } else {
    $('form-data-note').textContent = `${business} can see this request and the contact details you share.`;
  }
  if (preview) actionLabel = 'Finish preview';
  else if (formData.demo) actionLabel = 'Send demo request';
  else if (typeof form.cta === 'string' && form.cta.trim()) actionLabel = form.cta.trim();
  setSubmitLabel(actionLabel);
  projectFields(formData);
  const contact = $('contact-fields');
  inputField(contact, 'name', 'Name', {
    required: true, maxLength: 100, autocomplete: 'name', placeholder: 'Your name',
  });
  inputField(contact, 'email', 'Email', {
    required: true, type: 'email', maxLength: 254, autocomplete: 'email', placeholder: 'name@example.com',
  });
  consentField(formData.business);
  $('form-load').hidden = true;
  $('form-shell').hidden = false;
}

async function startup() {
  const match = /^\/f\/([a-z0-9][a-z0-9-]{0,127})\/?$/.exec(location.pathname);
  if (!match) {
    unavailableState('Check the link and try again.');
    return;
  }
  const notice = $('form-load');
  notice.textContent = 'Loading request form…';
  endpoint = `/api/public/forms/${encodeURIComponent(match[1])}`;
  try {
    const result = await request(endpoint);
    if (result.ok && result.body?.form) populate(result.body.form);
    else if (result.status === 404) unavailableState('This page hasn’t been published or is no longer available. Ask the business for a current link.');
    else unavailableState('We couldn’t load this form. Try again in a moment.', true);
  } catch {
    unavailableState('We couldn’t load this form. Check your connection and try again.', true);
  }
}

$('request-next').addEventListener('click', forward);
$('request-back').addEventListener('click', () => setStep('project'));
$('request-form').addEventListener('submit', submit);
$('preview-restart').addEventListener('click', () => {
  $('request-receipt').hidden = true;
  $('request-form').hidden = false;
  setStep('project');
});
startup();

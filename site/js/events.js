const eventForm = document.querySelector('[data-form="events"]');
const locationOptions = eventForm.querySelectorAll('input[name="location"]');

function selectEventLocation(option) {
  option.checked = true;
  for (const location of locationOptions) {
    location.defaultChecked = location === option;
  }
  for (const venue of eventForm.querySelectorAll('[data-event-venue]')) {
    venue.hidden = venue.dataset.eventVenue !== option.value;
  }
  eventForm.elements.interest.value = `Event or large party — ${option.dataset.city}`;
  eventForm.querySelector('[type="submit"]').textContent = `Send to the ${option.dataset.city} team`;
}

function selectLinkedLocation() {
  const key = location.hash.slice(1);
  for (const option of locationOptions) {
    if (option.value === key) selectEventLocation(option);
  }
}

for (const option of locationOptions) {
  option.addEventListener('change', () => selectEventLocation(option));
}
window.addEventListener('hashchange', selectLinkedLocation);
selectLinkedLocation();

eventForm.addEventListener('submit', (event) => {
  const fields = eventForm.elements;
  if (!fields.budget_amount.checkValidity()) {
    event.preventDefault();
    event.stopImmediatePropagation();
    fields.budget_amount.reportValidity();
    return;
  }

  const amount = fields.budget_amount.value;
  const basis = fields.budget_basis.value === 'per_person' ? 'per person' : 'total';
  fields.budget.value = amount ? `$${amount} ${basis}` : '';
  fields.date_flexibility.value = fields.date_flexible.checked ? 'Yes' : '';
}, true);

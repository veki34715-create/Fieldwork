"use strict";

const examples = {
  studio: "I build websites for independent restaurants in Croatia. Projects start at €600. I help owners replace confusing menus and outdated sites with a fast mobile website and a clear way to book a table.",
  landscape: "I design and install low-maintenance gardens for homeowners within 30 km of Zagreb. Projects start at €1,500. I’m looking for homeowners who want to start in the next three months.",
  coach: "I offer one-on-one career coaching for mid-career professionals moving into their first management role. My six-session package starts at €450. Clients can meet online."
};

const form = document.querySelector(".brief");
const input = document.getElementById("business-brief");
const error = document.getElementById("brief-error");

function clearError() {
  error.textContent = "";
  error.hidden = true;
  input.removeAttribute("aria-invalid");
}

document.querySelectorAll("button[data-example]").forEach((button) => {
  button.addEventListener("click", () => {
    const example = examples[button.dataset.example];
    if (!example) return;
    if (input.value.trim() && !Object.values(examples).includes(input.value) &&
        !window.confirm("Replace your description with this example?")) return;
    input.value = example;
    clearError();
    input.focus({ preventScroll: true });
    input.setSelectionRange(example.length, example.length);
  });
});

input.addEventListener("input", clearError);

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const brief = input.value.trim();
  if (!brief) {
    input.setAttribute("aria-invalid", "true");
    error.textContent = "Describe what your business offers before continuing.";
    error.hidden = false;
    input.focus();
    return;
  }
  try {
    sessionStorage.setItem("fwBrief", brief);
  } catch {
    error.textContent = "This browser couldn’t save your description for the next page. You can copy it and paste it into the workspace.";
    error.hidden = false;
    return;
  }
  window.location.assign("/app");
});

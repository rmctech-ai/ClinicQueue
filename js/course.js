window.COURSE = {
 "short": "ClinicQueue",
 "key": "clinicqueue-sim-v1",
 "prompt": "$",
 "termTitle": "terminal",
 "where": "aws cli",
 "lab": "sim",
 "handsOn": "Simulator challenge",
 "errRe": "INCIDENT|ERROR|503|504|500|409|DLQ|denied|Denied|error|failed|ALARM",
 "cats": [["all", "ALL"], ["flow", "FLOW"], ["data", "DATA"], ["security", "SECURITY"], ["ops", "OPERATIONS"]],
 "catTitle": { "flow": "THE HAPPY PATH", "data": "DATA CORRECTNESS", "security": "SECURITY CONTROLS", "ops": "SCALE, RELEASES & RESILIENCE" },
 "kinds": {
  "cli": ["SHELL", "#16a34a"],
  "aws": ["AWS CLI", "#d97706"],
  "sql": ["SQL", "#2563eb"],
  "log": ["LOGS", "#0d9488"],
  "conf": ["CONFIG", "#7c3aed"],
  "err": ["FAILURE", "#e11d48"]
 },
 "layers": ["EDGE", "APP", "DATA", "NETWORK", "DELIVERY", "RESILIENCE"],
 "levels": [[0, "INTERN"], [150, "CLINIC IT"], [400, "CONTAINER BUILDER"], [800, "CLOUD ENGINEER"], [1300, "RELIABILITY-MINDED ENGINEER"], [2000, "SOLUTIONS ARCHITECT"]]
};
COURSE.errRe = new RegExp(COURSE.errRe);

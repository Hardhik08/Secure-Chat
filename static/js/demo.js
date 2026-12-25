import { DotField } from "./dots.js";

const $ = (id) => document.getElementById(id);
const field = new DotField($("dots"), { textSize: 88 });

function render() {
  field.show(field.layout($("text").value)[0] ?? []);
}

field.onLayout = render;
render();
field.start();

$("text").addEventListener("input", render);
$("size").addEventListener("input", () => {
  field.textSize = Number($("size").value);
  render();
});
$("dot").addEventListener("input", () => {
  field.dot = Number($("dot").value);
  field.resize();
});
$("speed").addEventListener("input", () => {
  field.speed = Number($("speed").value);
});
$("freeze").addEventListener("click", () => {
  if (field.running) field.stop();
  else field.start();
  $("freeze").textContent = field.running ? "Freeze the dots" : "Move the dots";
});

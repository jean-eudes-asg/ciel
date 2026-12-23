import type { PetMoment } from "./types";

const { sin, cos, PI } = Math;

// Body and face share the same envelope. At both ends every joint is at
// rest, including when the owner only paints the last frame.
export function gesture(id: string, moment: PetMoment) {
  const t = moment.progress, a = PI * t;
  const pulse = sin(a) ** 2;
  const wave = pulse * sin(4 * a);
  const pose = { x: 0, y: 0, roll: 0, stretch: 0, blink: 0, joy: false, beat: 0 };
  switch (moment.kind) {
    case "pet":
      pose.joy = true;
      pose.roll = -0.14 * pulse;
      pose.y = -7 * pulse;
      pose.beat = wave;
      break;
    case "tickle":
      pose.joy = true;
      pose.roll = 0.17 * wave;
      pose.beat = wave;
      pose.y = -12 * Math.abs(wave);
      break;
    case "glance":
      pose.x = wave * 5;
      pose.roll = wave * 0.1;
      pose.blink = Math.max(0, 1 - Math.abs(t - 0.8) * 19);
      break;
    case "cold": case "snow":
      pose.x = 3.6 * pulse * sin(21 * a);
      pose.stretch = -0.07 * pulse;
      pose.blink = pulse;
      break;
    case "rain":
      pose.roll = -0.14 * pulse;
      pose.y = 4 * pulse;
      pose.blink = pulse;
      break;
    case "hot": case "dusk":
      pose.y = 6 * pulse;
      pose.roll = 0.13 * pulse;
      pose.blink = pulse;
      break;
    case "dawn":
      pose.stretch = 0.12 * pulse;
      pose.y = -8 * pulse;
      pose.joy = pulse > 0.45;
      break;
    case "habit":
      switch (id) {
        case "noir": // Stretch the back, ears down, then knead with both paws.
          pose.stretch = 0.16 * pulse; pose.y = -9 * pulse; pose.blink = pulse; pose.beat = 1.6 * wave;
          break;
        case "pico":
          pose.x = 28 * wave; pose.roll = 0.29 * wave; pose.beat = pulse;
          break;
        case "ember":
          pose.stretch = 0.09 * wave; pose.roll = -0.16 * wave; pose.blink = pulse; pose.x = -7 * pulse;
          break;
        case "lumi":
          pose.stretch = 0.12 * wave; pose.y = -13 * pulse; pose.beat = wave;
          break;
        case "boo":
          pose.x = 13 * wave; pose.y = -11 * pulse; pose.roll = 0.22 * wave;
          break;
        case "blob":
          pose.stretch = 0.21 * wave; pose.y = -16 * Math.max(0, wave);
          break;
        case "orbit":
          pose.roll = 0.35 * pulse; pose.y = -6 * pulse;
          break;
        case "byte":
          pose.beat = pulse; pose.roll = -0.1 * pulse; pose.joy = pulse > 0.4;
          break;
        case "yuki":
          pose.beat = wave; pose.roll = 0.21 * pulse; pose.blink = pulse;
          break;
        case "sprout":
          pose.stretch = 0.13 * pulse; pose.beat = 1.6 * wave; pose.y = -7 * pulse;
          break;
        case "inky":
          pose.beat = 1.4 * wave; pose.y = -9 * Math.abs(wave); pose.roll = wave * 0.12;
          break;
        case "pip":
          pose.beat = pulse * sin(10 * a); pose.y = -16 * pulse; pose.roll = 0.1 * wave;
          break;
        case "cloud":
          pose.stretch = 0.09 * wave; pose.y = -8 * pulse; pose.blink = pulse;
          break;
      }
  }
  return pose;
}

export function particles(c: CanvasRenderingContext2D, id: string, { kind, progress: t }: PetMoment) {
  const a = PI * t, pulse = sin(a) ** 2;
  c.save();
  c.globalAlpha *= pulse;
  function dot(x: number, y: number, radius: number, color: string) {
    c.beginPath();
    c.arc(x, y, radius, 0, 2 * PI);
    c.fillStyle = color;
    c.fill();
  }
  if (kind === "pet" || kind === "tickle") {
    c.translate(48 + 14 * sin(a), -18 - 55 * t);
    c.rotate(0.25 * sin(3 * a));
    c.fillStyle = "#ff6589";
    c.fill(new Path2D("M0 10C-27 -7 -6 -18 0 -7C6 -18 27 -7 0 10"));
  } else if (kind === "rain" || kind === "snow") {
    for (let i = 0; i < 8; i++) {
      const x = (i % 2 ? 1 : -1) * (65 + (i * 11) % 30);
      const y = -71 + ((t * 1.25 + i * 0.37) % 1) * 112;
      if (kind === "rain") {
        c.lineCap = "round";
        c.lineWidth = 4;
        c.strokeStyle = "#7fbaff";
        c.stroke(new Path2D("M" + x + " " + y + "l-3 9"));
      } else dot(x + 6 * sin(a * 3 + i), y, 4, "#f6fbff");
    }
  } else if (kind === "cold" || kind === "hot") {
    for (let i = 0; i < 3; i++) dot(41 + t * 29 + 10 * i, -9 - (t * 38 + i * 14) % 48, 4 + t * 4, "#d6faffbf");
  } else if (kind === "dusk" || kind === "dawn") {
    dot(69, -34 - 22 * pulse, 13, kind === "dusk" ? "#fff4ce" : "#ffbe50");
    if (kind === "dusk") dot(74, -38 - 22 * pulse, 10, "#6269af");
  } else if (kind === "habit") {
    if (id === "orbit") {
      const x = 82 * cos(a);
      dot(x, 15 * sin(2 * a), 17, "#f9edbe");
      dot(x + 1, 15 * sin(2 * a), 14, "#4e457e");
    } else if (id === "ember") {
      for (let i = 0; i < 7; i++) {
        const k = Math.max(0, (t - 0.2) * 1.36);
        dot(16 + k * (71 + i * 4), 16 - k * (44 + 18 * sin(i)) + i, 2 + i % 3, i % 2 ? "#ff8e31" : "#ffde65");
      }
    } else if (id === "pip" || id === "byte") {
      c.fillStyle = id === "pip" ? "#72412b" : "#326acc";
      c.font = "bold 26px system-ui";
      c.fillText(id === "pip" ? "♪" : "✦", 57, -23 - 32 * t);
    } else if (id === "sprout") {
      for (let i = 0; i < 6; i++) dot(27 + 6 * cos(i * PI / 3), -58 + 6 * sin(i * PI / 3), 4.5, "#ff8eaa");
      dot(27, -58, 4, "#ffd75b");
    } else if (id === "cloud") {
      for (let i = 0; i < 3; i++) dot(52 + i * 15, 21 - 33 * t + sin(i * 2) * 9, 7 + i * 2, "#eaf6ff");
    }
  }
  c.restore();
}

/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
export const ROUTING_TIME = {
  launch: 110,
  gateway: 890,
  route: 1620,
  upstream: 2540,
  reply: 3220,
  relay: 3960,
  result: 4860,
  end: 5210,
}

type Point = { x: number; y: number }
type Path = readonly Point[]
type RoutingElements = {
  scene: HTMLDivElement
  canvas: HTMLCanvasElement
  gateway: HTMLDivElement
  client: HTMLSpanElement
  upstream: HTMLUListElement
}

const samples = 40

function curve(start: Point, end: Point, vertical = false): Path {
  const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
  const first = vertical
    ? { x: start.x, y: middle.y }
    : { x: middle.x, y: start.y }
  const second = vertical
    ? { x: end.x, y: middle.y }
    : { x: middle.x, y: end.y }
  return Array.from({ length: samples + 1 }, (_, index) => {
    const t = index / samples
    const u = 1 - t
    return {
      x:
        u ** 3 * start.x +
        3 * u ** 2 * t * first.x +
        3 * u * t ** 2 * second.x +
        t ** 3 * end.x,
      y:
        u ** 3 * start.y +
        3 * u ** 2 * t * first.y +
        3 * u * t ** 2 * second.y +
        t ** 3 * end.y,
    }
  })
}

function at(path: Path, fraction: number): Point {
  const index = fraction * samples
  const a = path[Math.floor(index)]
  const b = path[Math.ceil(index)]
  const mix = index % 1
  return { x: a.x + (b.x - a.x) * mix, y: a.y + (b.y - a.y) * mix }
}

function progress(time: number, from: number, to: number): number {
  const fraction = Math.max(0, Math.min(1, (time - from) / (to - from)))
  return fraction * fraction * (3 - 2 * fraction)
}

function measureRoutes(elements: RoutingElements) {
  const bounds = elements.scene.getBoundingClientRect()
  if (!bounds.width || !bounds.height) return null
  const styles = getComputedStyle(elements.scene)
  const mobile = styles.getPropertyValue('--routing-stacked').trim() === '1'
  const client = elements.client.getBoundingClientRect()
  const gateway = elements.gateway.getBoundingClientRect()
  const center = {
    x: gateway.left + gateway.width / 2 - bounds.left,
    y: gateway.top + gateway.height / 2 - bounds.top,
  }
  const source = {
    x: client.left + client.width / 2 - bounds.left,
    y: client.top + client.height / 2 - bounds.top,
  }
  const entry = mobile
    ? { x: center.x, y: gateway.top - bounds.top + 0.5 }
    : { x: gateway.left - bounds.left + 0.5, y: center.y }
  const exit = { x: gateway.right - bounds.left - 0.5, y: center.y }
  const listLeft = elements.upstream.getBoundingClientRect().left - bounds.left
  const ports = Array.from(elements.upstream.children, (label) => {
    const box = label.getBoundingClientRect()
    return { x: listLeft, y: box.top + box.height / 2 - bounds.top }
  })
  const intake = curve(source, entry, mobile)
  const branches = ports.map((port) => curve(exit, port))
  return {
    bounds,
    source,
    ports,
    intake,
    branches,
    intakeBack: [...intake].reverse(),
    branchesBack: branches.map((branch) => [...branch].reverse()),
    trace: styles.getPropertyValue('--routing-trace').trim(),
    request: styles.getPropertyValue('--routing-request').trim(),
    response: styles.getPropertyValue('--routing-response').trim(),
    ground: styles.getPropertyValue('--routing-ground').trim(),
  }
}

export function createRoutingDrawing(elements: RoutingElements): {
  measure: () => void
  draw: (time: number, target: number, video: boolean) => void
} {
  let context: CanvasRenderingContext2D | null = null
  let layout: ReturnType<typeof measureRoutes>

  function measure(): void {
    layout = measureRoutes(elements)
    if (!layout) return
    context ??= elements.canvas.getContext('2d')
    if (!context) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    elements.canvas.width = Math.round(layout.bounds.width * ratio)
    elements.canvas.height = Math.round(layout.bounds.height * ratio)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
  }

  function draw(time: number, target: number, video: boolean): void {
    if (!layout || !context || !layout.branches[target]) return
    const routing = layout
    const pen = context

    function stroke(
      path: Path,
      color: string,
      width: number,
      opacity: number,
      start = 0,
      end = 1
    ): void {
      if (end <= start || opacity <= 0) return
      const from = at(path, start)
      const to = at(path, end)
      pen.globalAlpha = opacity
      pen.beginPath()
      pen.moveTo(from.x, from.y)
      for (
        let index = Math.floor(start * samples) + 1;
        index < end * samples;
        index++
      ) {
        pen.lineTo(path[index].x, path[index].y)
      }
      pen.lineTo(to.x, to.y)
      pen.strokeStyle = color
      pen.lineWidth = width
      pen.stroke()
      pen.globalAlpha = 1
    }

    function dot(
      point: Point,
      color: string,
      radius: number,
      outline = false
    ): void {
      pen.beginPath()
      pen.arc(point.x, point.y, radius, 0, Math.PI * 2)
      if (outline) {
        pen.strokeStyle = color
        pen.lineWidth = 1
        pen.stroke()
        return
      }
      pen.fillStyle = color
      pen.fill()
    }

    function requestPacket(path: Path, fraction: number): void {
      if (fraction <= 0 || fraction >= 1) return
      stroke(
        path,
        routing.request,
        3.5,
        0.15,
        Math.max(0, fraction - 0.2),
        fraction
      )
      dot(at(path, fraction), routing.request, 2.6)
    }

    function responsePackets(path: Path, start: number, end: number): void {
      for (let index = 2; index >= 0; index--) {
        const fraction = progress(time - index * 95, start, end)
        if (fraction <= 0 || fraction >= 1) continue
        const point = at(path, fraction)
        if (video) {
          pen.fillStyle = routing.ground
          pen.fillRect(point.x - 3.5, point.y - 2.5, 7, 5)
          pen.strokeStyle = routing.response
          pen.lineWidth = 0.85
          pen.strokeRect(point.x - 3.5, point.y - 2.5, 7, 5)
        } else {
          dot(point, routing.response, 2.5 - index * 0.45)
        }
      }
    }

    const marks = ROUTING_TIME
    const arrival = progress(time, marks.launch, marks.gateway)
    const forward = progress(time, marks.route, marks.upstream)
    const back = progress(time, marks.reply, marks.relay)
    const delivered = progress(time, marks.relay, marks.result - 190)
    const settle = progress(time, marks.result, marks.end)
    const branch = routing.branches[target]
    const branchBack = routing.branchesBack[target]
    pen.clearRect(0, 0, routing.bounds.width, routing.bounds.height)
    stroke(routing.intake, routing.trace, 0.8, 0.48)
    routing.branches.forEach((path, index) => {
      stroke(
        path,
        routing.trace,
        0.8,
        index === target ? 0.48 : 0.48 - forward * 0.18
      )
      dot(routing.ports[index], routing.trace, 2.2)
    })
    stroke(
      routing.intake,
      routing.request,
      1.1,
      0.68 * (1 - delivered),
      0,
      arrival
    )
    stroke(branch, routing.request, 1.1, 0.76 * (1 - back), 0, forward)
    stroke(branchBack, routing.response, 1.2, 0.9, 0, back)
    stroke(routing.intakeBack, routing.response, 1.2, 0.9, 0, delivered)
    requestPacket(routing.intake, arrival)
    requestPacket(branch, forward)
    responsePackets(branchBack, marks.reply, marks.relay)
    responsePackets(routing.intakeBack, marks.relay, marks.result - 190)

    if (time >= marks.route) {
      const color = time >= marks.reply ? routing.response : routing.request
      const dwell = progress(time, marks.upstream, marks.reply)
      dot(routing.ports[target], color, 3)
      dot(routing.ports[target], color, 5.1 + 12 * dwell * (1 - dwell), true)
    }
    if (settle > 0 && settle < 1) {
      pen.globalAlpha = 0.65 * (1 - settle)
      dot(
        routing.source,
        routing.response,
        elements.client.offsetWidth / 2 + 13 * settle,
        true
      )
      pen.globalAlpha = 1
    }
  }

  return { measure, draw }
}

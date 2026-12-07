import React, { useEffect, useRef } from 'react'

interface SpoilerParticlesProps {
  revealed: boolean
}

export function SpoilerParticles({ revealed }: SpoilerParticlesProps) {
  const containerRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    // Clear existing particles
    container.innerHTML = ''

    // Generate 70-80 particles with random properties
    const particleCount = 70 + Math.floor(Math.random() * 11)

    for (let i = 0; i < particleCount; i++) {
      const particle = document.createElement('span')
      particle.className = 'spoiler-particle'

      const core = document.createElement('span')
      core.className = 'spoiler-particle-core'

      // Random properties for each particle
      const x = Math.random() * 100
      const y = Math.random() * 100
      const size = 1 + Math.random() * 2.5 // 1-3.5px
      const opacity = 0.2 + Math.random() * 0.5 // 0.2-0.7
      const rotation = Math.random() * 360 // 0-360deg
      const scale = 0.6 + Math.random() * 0.8 // 0.6-1.4
      const driftX = (Math.random() - 0.5) * 8 // -4 to 4px
      const driftY = (Math.random() - 0.5) * 8 // -4 to 4px
      const driftDuration = 2 + Math.random() * 3 // 2-5s
      const revealDelay = Math.random() * 0.3 // 0-0.3s
      const revealDuration = 0.4 + Math.random() * 0.3 // 0.4-0.7s

      particle.style.left = `${x}%`
      particle.style.top = `${y}%`
      particle.style.setProperty('--particle-size', `${size}px`)
      particle.style.setProperty('--particle-opacity', `${opacity}`)
      particle.style.setProperty('--particle-rotation', `${rotation}deg`)
      particle.style.setProperty('--particle-scale', `${scale}`)
      particle.style.setProperty('--particle-drift-x', `${driftX}px`)
      particle.style.setProperty('--particle-drift-y', `${driftY}px`)
      particle.style.setProperty('--particle-drift-duration', `${driftDuration}s`)
      particle.style.setProperty('--particle-delay', `${revealDelay}s`)
      particle.style.setProperty('--particle-duration', `${revealDuration}s`)

      particle.appendChild(core)
      container.appendChild(particle)
    }
  }, [])

  return <span ref={containerRef} className="spoiler-particles" aria-hidden="true" />
}

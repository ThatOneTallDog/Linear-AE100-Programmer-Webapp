import { COMMANDS } from '../core/protocol/commands'

const label = { yes: 'Yes', no: 'Keypad only', unverified: 'Unverified' } as const

export function ReferenceTab() {
  return (
    <>
      <h2>Setting up the call</h2>
      <p>
        This page turns your roster into telephone keypad tones. You place the call with whatever you normally use (Microsoft Teams, a softphone, a desk phone on
        speaker); the page plays tones into the call and listens for the unit's beeps.
      </p>
      <ul>
        <li>
          <strong>Dialers process microphone audio.</strong> Noise suppression, echo cancellation and automatic gain are designed for speech and can distort or
          remove tones. Turn noise suppression off (in Teams: Settings → Devices → Noise suppression → Off) for the call.
        </li>
        <li>
          <strong>Best: a virtual audio cable.</strong> Route this page's output straight into the dialer's microphone input (for example BlackHole or Loopback on
          macOS, VB-Cable on Windows) and choose that device under “Play tones through”. No room noise, no speaker distortion.
        </li>
        <li>
          <strong>Simplest: speaker to microphone.</strong> Works in a quiet room at moderate volume. If steps are rejected, lengthen the tone and gap to 200 ms or
          more.
        </li>
        <li>
          <strong>Always available: guided mode.</strong> The page shows the keys and you press them on the dialer's own keypad, which sends clean tones on every
          phone system.
        </li>
        <li>
          Test first: use “Send keys as tones” on the Program tab while on a call to a phone you can hear, or to a voicemail menu that reacts to keys.
        </li>
      </ul>

      <h2>AE-100 programming reference</h2>
      <p className="hint">
        Every programming step from the manual's reference table, with the Standard position number, the Alternate function code, and whether the manual allows
        it over the telephone. “Unverified” means the manual is silent or inconsistent for that method.
      </p>
      <table>
        <thead>
          <tr>
            <th>Step</th>
            <th>Standard</th>
            <th>Alternate</th>
            <th>Syntax (Standard)</th>
            <th>Factory</th>
            <th>Phone: Standard</th>
            <th>Phone: Alternate</th>
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {COMMANDS.map((c) => (
            <tr key={c.id}>
              <td>{c.title}</td>
              <td className="mono">{c.standard}</td>
              <td className="mono">{c.alternate}</td>
              <td className="mono">{c.syntax}</td>
              <td className="muted">{c.factoryDefault ?? ''}</td>
              <td><span className={`badge ${c.phone.standard}`}>{label[c.phone.standard]}</span></td>
              <td><span className={`badge ${c.phone.alternate}`}>{label[c.phone.alternate]}</span></td>
              <td className="muted">{c.notes ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        Independent project. Not affiliated with or endorsed by the manufacturer of the AE-100. Source: AE-100 Installation and Programming Instructions.
      </p>
    </>
  )
}

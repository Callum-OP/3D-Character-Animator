// The × in close buttons, drawn rather than typed: a font's × glyph sits below the middle of its line, so it looked
// off-centre in the boxed close buttons. This is centred exactly and follows the button's text colour.
export default function CloseIcon() {
  return (
    <svg className="close-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  )
}

// The prompt to paste into Claude with the exported board. Built locally from the goal that went into the PDF; with no goal the
// Goal line is left out and the skill sentence points at the references instead of "the goal above".
export function buildPrompt(goal: string) {
  const g = goal.trim()
  return [
    'I want to teach you a new skill.',
    ...(g ? ['', `Goal: ${g}`] : []),
    '',
    'I’m attaching a PDF reference board and the source videos I want you to review. Use the category notes to understand what I liked and why. Review the selected frames alongside the source videos where available, using the filenames and timestamps in the PDF.',
    '',
    `Turn what you learn into a reusable video editing skill ${g ? 'for the goal above' : 'based on these references'}. Explain the main rules and show one example of how you would apply them to a new Reel. If you can’t inspect a source video, say what you could verify from the PDF.`,
  ].join('\n')
}

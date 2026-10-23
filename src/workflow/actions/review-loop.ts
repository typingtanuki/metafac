export async function runReviewLoop(
  prompt: string,
  implement: (prompt: string) => Promise<void>,
  review: (priorFeedback: string[]) => Promise<string>,
): Promise<void> {
  const feedbackHistory: string[] = [];
  let retries = 0;

  while (true) {
    const implementationPrompt = feedbackHistory.length
      ? `${prompt}\n\nThe current implementation is in the working tree. Preserve useful existing work and address every item below. Do not repeat an approach that already failed.\n\nReviewer feedback:\n${feedbackHistory.map((item, index) => `${index + 1}. ${item}`).join("\n")}`
      : prompt;
    await implement(implementationPrompt);
    const feedback = await review(feedbackHistory);
    if (feedback.trim() === "OK") {
      console.log("Review passed.");
      return;
    }
    if (retries === 5) throw new Error(`Review failed after 5 retries: ${feedback}`);
    retries++;
    feedbackHistory.push(feedback);
    console.log(`Review requested changes; retrying implementation (${retries}/5)...`);
  }
}

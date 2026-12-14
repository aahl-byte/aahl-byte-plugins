---
name: requirements
description: Load before writing or reviewing requirements, acceptance criteria, user stories, a todo's request, a PR's test plan, or any .feature file. Covers the Gherkin format from Behaviour-Driven Development (BDD), where each requirement is a concrete example of behaviour in Given/When/Then steps that someone else can check without reading the code, and the standards a .feature file follows. Also load when a requirement reads as a wish ("should be fast", "handle errors gracefully") rather than something a person could confirm.
---

# Requirements as examples

Write each requirement as a concrete example of behaviour: what is already true, one thing that happens, and what anyone can then observe. A reader who has never seen the code can confirm or refute it by watching the system. A requirement that cannot be confirmed this way is a wish, and it stays a wish until it has an example.

The format is Gherkin, from Behaviour-Driven Development. It is the end state from `right-to-left` written at the level of single behaviours: each `Then` is a finish line someone else can check.

```gherkin
Feature: Account withdrawal
  Customers take cash out of their account, but never more than they hold.

  Scenario: Withdrawal within balance
    Given my account balance is $100
    When I withdraw $40
    Then I receive $40
    And my balance is $60

  Scenario: Withdrawal exceeding balance
    Given my account balance is $100
    When I withdraw $150
    Then the withdrawal is declined
    And my balance is still $100
```

## The parts

- **Feature** names the capability, followed by a few lines of free text on who it serves and why. Free text is description, not steps.
- **Scenario** is one example, titled by the behaviour it shows: "Withdrawal exceeding balance", not "Test 2".
- **Given** sets the state the example starts from. It describes the world, not the clicks that produced it.
- **When** is the single action or event under test.
- **Then** is the observable outcome: what a user sees, what is stored, what is sent. Never an internal call or a private variable.
- **And** and **But** continue the step type above them, so a scenario reads as prose.

Further constructs, used only when they remove repetition a reader would otherwise wade through:

- **Background** holds Given steps that every scenario in the file shares. Keep it to a few lines; a reader must hold it in mind through every scenario below.
- **Scenario Outline** with an **Examples** table runs one scenario shape over several rows of values. Use it when the rows differ only in data. When they differ in behaviour, write separate scenarios.
- **Rule** groups the scenarios that illustrate one business rule, with the rule stated in its title.
- **Data tables** under a step carry structured input; **doc strings** (`"""`) carry a block of text such as a message body.
- **Tags** (`@billing`, `@wip`) label a feature or scenario so a reader can find related ones.

```gherkin
Rule: Withdrawals never take the balance below zero

  Scenario Outline: Withdrawal against a $100 balance
    Given my account balance is $100
    When I withdraw <amount>
    Then the withdrawal is <result>

    Examples:
      | amount | result   |
      | $40    | approved |
      | $100   | approved |
      | $101   | declined |
```

## Writing a good scenario

- **Declarative, not imperative.** Describe intent and outcome in the domain's words: "When I sign in as an admin", not "When I type admin into #username and click Submit". The interface will change; the behaviour should not need rewriting when it does.
- **One behaviour, one When.** A second When means the scenario is testing a journey; split it where the first outcome can be observed.
- **Concrete values.** "$100" and "a balance of $40", not "some amount" or "a valid balance". The values are what make it an example, and the boundary values are where the bugs live.
- **Short.** Three to seven steps. A long Given usually hides a missing domain concept that deserves a name of its own ("Given a customer with an overdue invoice").
- **The unhappy paths are requirements too.** For each happy scenario, ask what happens at the limit, past the limit, with nothing, and twice in a row. Write the ones whose answer is not obvious.
- **No implementation in the Then.** "Then the order is saved" is a claim about storage a user cannot see; "Then the order appears in my order history" is a claim they can check.
- **One voice per file.** First person ("I withdraw") or third person ("the customer withdraws"), chosen once and held.

Where requirements live outside a `.feature` file, such as a todo's request, a PR body or a spec page, put the scenarios in a fenced ```` ```gherkin ```` block under the prose that says why the work matters.

## .feature file standards

- **One Feature per file**, named after the capability in kebab-case: `account-withdrawal.feature`. Group files in folders by domain area, not by sprint or ticket.
- **Indentation is two spaces per level**: Feature at column 0; Background, Rule and Scenario at 2 (Scenario at 4 inside a Rule); steps two deeper than their scenario; tables and doc strings two deeper than their step. No tabs.
- **One blank line between scenarios**, none between the steps of one scenario.
- **Capitalise keywords as Gherkin defines them** (`Given`, `Scenario Outline`, `Examples`) and start each step's text in lower case after the keyword.
- **Align table pipes** so each column reads as a column.
- **Tags sit on the line directly above** the Feature, Rule or Scenario they label, lower case and kebab-case. Tags on a Feature apply to every scenario inside it.
- **Comments start with `#`** on their own line and explain only what the scenario cannot say for itself. A file that needs many comments needs clearer scenarios.
- **No ticket ids in titles or descriptions.** A tag may carry one where the repo's convention asks for it.
- **Scenario titles are unique within a file** and read as the behaviour shown, so a list of titles alone summarises the feature.

## Self-check

- **Stranger test.** Could someone who has never seen the code decide whether each scenario passes by using the system?
- **Wish test.** Does any line say "should", "properly", "gracefully", "fast" or "user-friendly" without a number or an observable outcome behind it?
- **Interface test.** Would a redesign of the screens force a rewrite of any step? That step describes clicks, not behaviour.
- **Boundary test.** Is there a scenario at the limit and one just past it?
- **Title test.** Read only the scenario titles. Do they describe the feature on their own?

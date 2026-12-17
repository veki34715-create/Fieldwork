# Finding prospects and recognizing real inquiries

A company that appears in search results **might fit** your offer. A person who fills out your form has **asked for help**. Fieldwork keeps them in separate views. A search result never becomes an inquiry just because the words match.

This is a review of public product documentation and design guidance, not a usability study, market-size estimate or conversion benchmark. The recommendations below explain the design direction. The [README](../README.md) describes the actual build.

## Product decisions

| Question | What the sources show | Design choice |
| --- | --- | --- |
| How should an owner find possible customers? | [Clay](https://university.clay.com/lessons/find-companies-and-people-with-search) supports company searches. [Apollo](https://knowledge.apollo.io/hc/en-us/articles/4409803718669-Save-Share-and-Set-Alerts-for-Searches) lets users save criteria and set alerts. | Reuse a campaign’s audience and service area. Show the search terms so the owner can refine the brief. Don't run unattended searches. |
| Why trust a candidate? | [Claygent](https://university.clay.com/docs/claygent-builder) combines research with scoring. [HubSpot](https://knowledge.hubspot.com/records/manage-duplicate-records) uses company domains among other signals when identifying duplicates. | Return the strongest result per host, show its source and say what the evidence leaves open. Let the owner verify it. |
| What should the owner type? | [Typeform](https://help.typeform.com/hc/en-us/articles/36052634825108-What-are-the-different-form-modes-in-Typeform) generates lead-qualification questions from a business description. | Start with the service in the owner's words. Make the resulting customer experience reviewable before anyone shares it. |
| Which questions earn their place? | [GOV.UK](https://design-system.service.gov.uk/patterns/question-pages/) recommends asking only what is needed and asking once. [W3C](https://www.w3.org/WAI/tutorials/forms/) describes labels, grouping, instructions and error recovery. | Ask what changes a decision or a reply. Make required fields clear. Keep answers intact on correction, including on a phone. |
| How does someone find it? | [Tally](https://tally.so/help/faq) documents links, embedding and tracking parameters. | A link should work independently of the owner's workspace. Share it where interested people already find the business. Keep names and contact details out of URLs. |
| What does a score mean? | [HubSpot](https://knowledge.hubspot.com/scoring/understand-the-lead-scoring-tool) distinguishes fit from engagement. [LinkedIn Sales Navigator](https://www.linkedin.com/help/sales-navigator/answer/a798004) ties intent signals to observed activity. | Explain priority using the visitor's actual answers. Missing information is a follow-up question, not proof of disinterest. A score is not a probability of sale. |
| What happens after submit? | [Unbounce](https://documentation.unbounce.com/hc/en-us/articles/203510244-Getting-Your-Leads) records form submissions in a leads table. [Pipedrive](https://support.pipedrive.com/en/article/lead-labels) uses labels and filters to organize work. | Confirm receipt, then make the inquiry easy for the owner to find and act on. Never imply an appointment or price is confirmed just because a form was submitted. |
| What should the owner measure? | [Unbounce](https://documentation.unbounce.com/hc/en-us/articles/4408402992020-Why-Am-I-Seeing-More-Conversions-Than-Leads) explains how button clicks inflate conversion counts. [HubSpot](https://knowledge.hubspot.com/records/use-lifecycle-stages) distinguishes leads, opportunities and customers. | Count received requests separately from visits, qualification decisions and wins. Exclude test submissions from business results. |
| What should stay private? | The [European Commission](https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/principles-gdpr_en) describes purpose limitation, data minimisation, retention and security. | Collect the minimum needed to answer a request. Don't treat it as permission for unrelated marketing. Limit access and plan for deletion. |

## How to read Discover

For example, a studio that designs hotel websites should search for **independent hotels in York**, not **web design in York**. The second search is more likely to find competitors.

1. **Choose the audience.** The server takes the campaign audience and region or tries to extract a target from a phrase like “web design for independent hotels in York.” A business category is needed. Use public criteria only. The server removes common email, telephone and URL patterns, but this isn't a general-purpose privacy filter.
2. **Look in several ways.** A completed live run makes five [Brave Web Search requests](https://api-dashboard.search.brave.com/api-reference/web/search/get): the core phrase, official sites, service or booking pages, team information and locations. For recognized Croatian regions, the last two requests use Croatian search and a small set of translated terms. Each request asks for up to 20 results. Five requests can count against the operator’s plan even when none match. There are no automatic retries.
3. **Filter and rank.** The server checks titles, excerpts and HTTPS link formats, not the content of target sites. It drops common directories, social websites, profile paths and unsupported links. It groups by hostname, ignoring a leading www, so distinct sites on a shared platform stay separate. It shows up to 30 matches. Multiple domains or subdomains can still represent one company.
4. **Read the evidence.** At least one audience term or recognized equivalent must match. A match starts at 35 points, with up to 25 more for audience coverage, 10 for matching the title, 10 for service or keyword signals and up to 20 for location coverage. With no region, the total out of 80 is rescaled to 100. This is a fixed text rule, not a trained prediction. Even 100 says nothing about willingness to pay. The separate Inbox score uses actual form answers.
5. **Verify before acting.** Company labels are inferred from page titles. Snippets can be stale or refer to a different business. Filters miss some aggregators and exclude some legitimate sites. A link can change after indexing. Check the source, business identity and service area yourself. Search doesn't prove commercial interest or permission to contact. Fieldwork doesn't send outreach, harvest contact lists, or crawl arbitrary websites.

The demo contains six fictional UK hospitality examples, regardless of the campaign. Live search requires a server-side key and never substitutes demo results for failures. Results are transient, outside the inquiry database and CSV. The search provider receives the query. A visitor's form answers are not used in it.

**Before enabling third-party access:** Review [Brave’s terms, sections 3 and 4](https://api-dashboard.search.brave.com/terms-of-service) and the [rights included in your plan](https://brave.com/search/api/). The standard terms require a written agreement with end users carrying through usage restrictions, as well as appropriate notices and consents. They prohibit reselling results and using the API for unsolicited bulk email. The pilot doesn't supply those agreements. Keep live search for your own permitted testing until these requirements are addressed.

## A practical pilot

Ask three service businesses to try one offer each. Give each owner the same task: describe the service, correct anything misleading and open the result as a customer on a phone. Before collecting real data, check the privacy and access requirements in the README. Then observe whether:

1. The owner can identify a genuine business in the right category and region from the first five live results. Count duplicates and false matches, not just results returned.
2. A visitor can submit a request without help, recover from a typo and recognize what happens next.
3. The owner can find the request, explain which answers affected priority and write a useful first reply without asking for details the visitor already provided.

Record the first point of confusion and the questions owners still need to ask. Compare the usefulness of real inquiries with the old process before claiming any lift in conversion, time saved or revenue.

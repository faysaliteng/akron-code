'use strict';
/**
 * Names people call each other by, and other assistants. Only for this: the user calls the app "Diva", somebody in the room says
 * "Hey David, open the door", and that must not wake it. Small letters without accents, the way words.js compares them.
 */
module.exports = new Set(`
aaron abby abdul abdullah abhishek abigail adam adele aditi aditya adrian agnes ahmad ahmed aisha ajay akash alan albert alejandro alex alexa alexander alexandra alexis alfred ali alice alicia alina alisha alison allen amanda amar amber amelia ami amina amir amit amy ana anand andre andrea andreas andrew andy angela angelo anika anil anita anja anjali ann anna anne annie anton antonio anya april archie aria ariel arjun arman arthur arun asha ashley ashok asif astrid audrey aunt aunty austin ava axel ayaan ayesha
barbara barry bart bella ben benjamin bernard bernd beth betty bilal bill billy birgit bixby bjorn blake bob bobby boris brad brandon brenda brian bridget britta bruce bruno bryan
caleb cameron camilla candice carl carla carlos carmen carol caroline catherine cathy cecilia celine chad charles charlie charlotte chen chloe chris christian christina christine christoph christopher cindy claire clara clark claude claudia clemens colin connor cortana craig cristina curtis cynthia
daisy dale damian dan dana daniel daniela danielle danny daria darren dave david dawn dean deb debbie deborah debra deepa deepak deepika denis denise dennis derek devin devon dhruv diana diane dick diego dieter dilip dina dinesh dirk divya dmitri dominic don donald donna doris dorothy doug douglas dylan
earl eddie edgar edith eduardo edward eileen elaine elena elias elisa elizabeth ella ellen ellie elsa emily emma emre enzo eric erica erik erin ernest esther ethan eugene eva evan eve evelyn
fabian fahim faisal farah farhan farida fatima felix ferdinand fernando fiona flora florian frances francesca francesco francis francisco frank frankie franz fred frederik frida friedrich fritz
gabriel gabriela gary gavin gemini gemma geoff george georgia gerald gerard gerd gina gino giovanni gisela gita giulia gloria google gopal gordon grace graham grant greg gregory greta guido gunter gustav guy
habib hanna hannah hans harald harish harold harriet harris harry harsh hasan hassan hector heidi heike heinz helen helena helga helmut henri henry herbert holly horst howard hugo hussein
ian ibrahim ida igor ilse imran ines inga ingrid irene irina iris isaac isabel isabella ismail ivan ivy
jack jackie jacob jade jake jamal james jamie jan jana jane janet janice jared jarvis jasmine jason javier jay jean jeff jeffrey jenna jennifer jenny jeremy jerome jerry jess jesse jessica jill jim jimmy jo joan joanna joao joe joel johan johanna john johnny jon jonas jonathan jordan jorge jose josef joseph josh joshua joyce juan judith judy julia julian julie jurgen justin
kai kamal karen karim karin karl karla kate katharina katherine kathleen kathy katie katja kavita kayla keith kelly ken kenneth kenny kevin khaled khalid kim kiran klaus kofi krishna kristen kristin kumar kurt kyle
lakshmi lalit lana lara larry lars laura lauren laurence lea leah lee leila lena leo leon leonard leonardo leonie leroy leslie lewis liam lily lina linda lisa liz logan lola lorenzo louis louise luca lucas lucia lucy ludwig luigi luis luisa lukas luke luna lydia lynn
mabel maddie madison magda mahmoud malik mandy manfred manish manu manuel marc marco marcus margaret maria mariam marie marilyn marina mario marion mark marko markus marlene martha martin martina marvin mary mateo mathias matt matteo matthew matthias maurice max maya megan mehmet mehdi melanie melissa meera mia michael michaela michel michelle miguel mike mikhail mila milan mina minnie miriam mohamed mohammad mohammed mohan moira mona monica monika morgan morris moritz muhammad mustafa
nabil nadia nadine nancy naomi nasir natalia natalie natasha nathan nathaniel neha neil nelson nemo nicholas nick nicki nicola nicolas nicole nigel nikhil niklas nikolai nils nina nisha noah noor nora norbert norma norman
olaf oleg olga oliver olivia omar oscar oskar otto owen
pablo paige pam pamela paola paolo pascal patricia patrick paul paula pauline pavel pedro peggy penny pete peter petra phil philip philipp phoebe pierre pietro pooja prakash pranav preeti prince priya
rachel rafael rahim rahul raj rajesh ralf ralph ram ramesh randy rashid ravi ray raymond rebecca regina reinhard rekha renate rene ria ricardo richard rick rita rob robert roberto robin rodney roger rohan rohit roland roman ron ronald ronnie rosa rose rosie ross roy ruben ruby rudolf rudy russell ruth ryan
sabine sabrina sadia said salim sally salma sam samantha samir samuel sandeep sandra sandy sanjay santiago sara sarah sasha satish saul scott sean sebastian serena sergei sergio seth shabnam shah shane shannon sharon shaun sheila shelly shirley shiva shreya siddharth sidney siegfried silke silvia simon simone siri sita sofia sonia sonja sophia sophie stacy stan stanley stefan stefanie stella stephan stephanie stephen steve steven stuart sue sunil sunita suresh susan susanne suzanne sven sylvia
tamara tanja tanvir tanya tara tariq tasha ted teresa terry tess tessa theo theodor theresa thomas tiffany tim timo timothy tina toby tobias todd tom tomas tommy toni tony tracy travis trevor tristan tyler
ulrich ulrike umar ursula usha ute uwe
valentin valentina valerie vanessa vera veronica vic vicky victor victoria vijay vikram vince vincent viola virginia vishal vivek vivian vlad vladimir
wade walter wanda warren wayne wendy werner wilhelm will william willy winston wolfgang
xavier yan yann yannick yasmin yasmine yosef yuki yusuf yves yvonne
zach zachary zahra zain zara zoe zoey
dad daddy mom mommy mum mummy mama mamma papa grandma grandpa granny sis bro dude man guys everyone everybody buddy honey baby darling sweetie boss sir there you kids boys girls doctor
`.trim().split(/\s+/));

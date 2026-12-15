import { FRENCH as ASANA } from './trackers/asana.fr.ts';
import { FRENCH as CLICKUP } from './trackers/clickup.fr.ts';
import { FRENCH as GITLAB } from './trackers/gitlab.fr.ts';
import { FRENCH as JIRA } from './trackers/jira.fr.ts';
import { FRENCH as SLACK } from './trackers/slack.fr.ts';

/**
 * The console in French (FRU-120). The key is the English sentence a screen shows: see `i18n.ts`.
 *
 * A name of a product is a key too when a screen shows it through `t`, and it reads the same.
 *
 * FRU-621: the French of each connector of a plugin is in its own file, `trackers/<kind>.fr.ts`, and
 * joins this map at its end. It loads with this map, when French is asked for.
 */
export const FRENCH: Readonly<Record<string, string>> = {
  Linear: 'Linear',

  'Fruitback cannot reach its server. Check your connection.':
    'Fruitback ne joint pas son serveur. Vérifiez votre connexion.',
  'Try again': 'Réessayer',
  'Sign in': 'Se connecter',
  'Your session ended. Sign in again in another tab: what you wrote here stays.':
    'Votre session a pris fin. Reconnectez-vous dans un autre onglet : ce que vous avez écrit ici reste.',
  'You are still signed out. Sign in in the other tab, then continue.':
    'Vous n’êtes toujours pas connecté. Connectez-vous dans l’autre onglet, puis continuez.',
  'Loading…': 'Chargement…',

  // FRU-758: the banner of the cookies of the Cloud, and « Cookie settings » of My account.
  'Cookies on Fruitback Cloud': 'Les cookies de Fruitback Cloud',
  'With your consent, Fruitback Cloud measures how teams get started, from the account to the first note, with PostHog in the EU. Nothing is loaded and no cookie of PostHog is set until you accept. Your notes, your pages and your visitors are never measured.':
    'Avec votre accord, Fruitback Cloud mesure comment les équipes démarrent, du compte à la première note, avec PostHog dans l’UE. Rien n’est chargé et aucun cookie de PostHog n’est posé avant que vous acceptiez. Vos notes, vos pages et vos visiteurs ne sont jamais mesurés.',
  'What is measured': 'Ce qui est mesuré',
  Refuse: 'Refuser',
  Accept: 'Accepter',
  'Cookie settings': 'Réglages des cookies',
  'You have not answered yet.': 'Vous n’avez pas encore répondu.',
  'You accepted the measure on {day}.': 'Vous avez accepté la mesure le {day}.',
  'You refused the measure on {day}.': 'Vous avez refusé la mesure le {day}.',
  'Fruitback Cloud measures how teams get started with PostHog in the EU, and only with your consent.':
    'Fruitback Cloud mesure comment les équipes démarrent avec PostHog dans l’UE, et seulement avec votre accord.',

  'My account': 'Mon compte',
  'Your name on notes, your addresses and how you sign in.':
    'Votre nom sur les notes, vos adresses et comment vous vous connectez.',
  'Sign-in and addresses': 'Connexion et adresses',
  Appearance: 'Apparence',
  Notifications: 'Notifications',
  Primary: 'Principale',
  'More for {email}': 'Plus pour {email}',
  'See all {count}': 'Tout voir ({count})',
  'Used {last}': 'Utilisé {last}',
  'More for {browser}': 'Plus pour {browser}',
  '{provider} gives your primary address. Make another address primary first, under « Addresses ».':
    '{provider} fournit votre adresse principale. Choisissez d’abord une autre adresse principale, dans « Adresses ».',
  'Type one email address, like name@company.com.': 'Saisissez une adresse e-mail, comme nom@entreprise.com.',
  'This address is the one of another Fruitback account. An address opens one account only.':
    'Cette adresse est celle d’un autre compte Fruitback. Une adresse n’ouvre qu’un seul compte.',
  'This address is already one of your account.': 'Cette adresse est déjà liée à votre compte.',
  'Too many links were sent in the last hour. Try again later.':
    'Trop de liens ont été envoyés dans l’heure. Réessayez plus tard.',
  'The link could not be sent. Try again.': 'Le lien n’a pas pu être envoyé. Réessayez.',
  'The link was not sent. Try again.': 'Le lien n’a pas été envoyé. Réessayez.',
  'This is your primary address. Make another one primary first.':
    'C’est votre adresse principale. Choisissez d’abord une autre adresse principale.',
  'A linked provider gives this address. Unlink it under « How you sign in » to take it away.':
    'Un fournisseur lié fournit cette adresse. Déliez-le dans « Comment vous vous connectez » pour la retirer.',
  'Sign in again first: the primary address changes only in the day after a sign-in.':
    'Reconnectez-vous d’abord : l’adresse principale ne change que dans la journée qui suit une connexion.',
  'This address is no longer one of your account. Reload the page.':
    'Cette adresse n’est plus liée à votre compte. Rechargez la page.',
  'Primary · on your notes and in the messages of Fruitback':
    'Principale · sur vos notes et dans les messages de Fruitback',
  'From {provider}': 'Fournie par {provider}',
  'Verified by Fruitback': 'Vérifiée par Fruitback',
  Addresses: 'Adresses',
  'A sign-in link sent to any of them opens your account, and their invitations are yours. Your notes and the messages of Fruitback use the primary one.':
    'Un lien de connexion envoyé à l’une d’elles ouvre votre compte, et leurs invitations sont les vôtres. Vos notes et les messages de Fruitback utilisent l’adresse principale.',
  '{email} is your primary address now. Fruitback sent a message to both addresses.':
    '{email} est désormais votre adresse principale. Fruitback a envoyé un message aux deux adresses.',
  'The addresses of your account did not load.': 'Les adresses de votre compte ne se sont pas chargées.',
  'Make primary': 'Rendre principale',
  'Remove {email}': 'Retirer {email}',
  'A sign-in link sent there no longer opens your account.':
    'Un lien de connexion envoyé là n’ouvrira plus votre compte.',
  'Add an address': 'Ajouter une adresse',
  'Send a link': 'Envoyer un lien',
  'This Fruitback sends no email: an address is added by a linked provider only.':
    'Ce Fruitback n’envoie pas d’e-mail : une adresse n’est ajoutée que par un fournisseur lié.',
  'Fruitback sent a link to {email}. Open it in this browser within a day: the address is added then.':
    'Fruitback a envoyé un lien à {email}. Ouvrez-le dans ce navigateur dans la journée : l’adresse est ajoutée à ce moment-là.',
  'Adding the address…': 'Ajout de l’adresse…',
  'Address added': 'Adresse ajoutée',
  '{email} is now an address of your account. A sign-in link sent there opens it.':
    '{email} est désormais une adresse de votre compte. Un lien de connexion envoyé là l’ouvre.',
  'Sign in first': 'Connectez-vous d’abord',
  'Sign in to Fruitback in this browser, with the account that asked for this address, then open the link again.':
    'Connectez-vous à Fruitback dans ce navigateur, avec le compte qui a demandé cette adresse, puis ouvrez de nouveau le lien.',
  'This link does not work': 'Ce lien ne fonctionne pas',
  'It was used already, it is older than a day, or it was asked by another account than the one signed in here. Add the address again from « My account ».':
    'Il a déjà servi, il a plus d’un jour, ou un autre compte que celui connecté ici l’a demandé. Ajoutez de nouveau l’adresse depuis « Mon compte ».',
  'This address was not added': 'Cette adresse n’a pas été ajoutée',
  'It is now the address of another Fruitback account.': 'C’est désormais l’adresse d’un autre compte Fruitback.',
  'The address is not added yet': 'L’adresse n’est pas encore ajoutée',
  'Name shown on notes': 'Nom affiché sur les notes',
  'How you sign in': 'Comment vous vous connectez',
  'Always on': 'Toujours actif',
  'Disconnect a browser you no longer use. It stops showing notes at once.':
    'Déconnectez un navigateur que vous n’utilisez plus. Il cesse aussitôt d’afficher les notes.',
  'The browsers where you are signed in did not load.': 'Les navigateurs où vous êtes connecté ne se sont pas chargés.',
  'This browser': 'Ce navigateur',
  'Console · another browser': 'Console · un autre navigateur',
  'Signed in {since} · used {last}': 'Connecté le {since} · utilisé le {last}',
  'This browser is still signed in: Fruitback did not end its session. Try again.':
    'Ce navigateur est toujours connecté : Fruitback n’a pas fermé sa session. Réessayez.',
  Disconnect: 'Déconnecter',
  'Sign out everywhere': 'Se déconnecter partout',
  'Sign out of every browser': 'Se déconnecter de tous les navigateurs',
  'Stay signed in': 'Rester connecté',
  'Every browser where the console is signed in to your account is signed out, this one too. The extension stays connected.':
    'Chaque navigateur où la console est connectée à votre compte est déconnecté, celui-ci aussi. L’extension reste connectée.',
  'You may still be signed in: Fruitback did not confirm the sign-out of every browser. Try again.':
    'Vous êtes peut-être encore connecté : Fruitback n’a pas confirmé la déconnexion de tous les navigateurs. Réessayez.',
  Profile: 'Profil',
  'Email link': 'Lien par e-mail',
  Language: 'Langue',
  'Your account did not take this language yet. It is kept in this browser, and sent again the next time you open the console.':
    'Votre compte n’a pas encore pris cette langue. Elle est gardée dans ce navigateur, et renvoyée la prochaine fois que vous ouvrez la console.',
  'Fruitback cannot send to this address. Use a full https:// address that the internet can reach.':
    'Fruitback ne peut pas envoyer à cette adresse. Utilisez une adresse https:// complète, joignable depuis internet.',
  'A secret is 16 to 256 characters, with no space. Leave it empty and Fruitback creates one.':
    'Un secret fait 16 à 256 caractères, sans espace. Laissez-le vide et Fruitback en crée un.',
  'REST API': 'API REST',
  'The address could not be kept just now. Try again.': 'L’adresse n’a pas pu être gardée pour le moment. Réessayez.',
  'Copy this secret now': 'Copiez ce secret maintenant',
  'Your receiver checks each request with it. Fruitback does not show it again.':
    'Votre récepteur vérifie chaque requête avec lui. Fruitback ne le montre plus ensuite.',
  Copy: 'Copier',
  'I kept it': 'Je l’ai gardé',
  'Address of your receiver': 'Adresse de votre récepteur',
  'Each note is posted there, signed. The notes stay in Fruitback too.':
    'Chaque note y est envoyée, signée. Les notes restent aussi dans Fruitback.',
  'Secret (optional)': 'Secret (facultatif)',
  'Leave it empty and Fruitback creates one, shown once.':
    'Laissez-le vide et Fruitback en crée un, montré une seule fois.',
  'Your receiver answered {status}': 'Votre récepteur a répondu {status}',
  'No answer: {error}': 'Pas de réponse : {error}',
  'Not sent yet': 'Pas encore envoyée',
  'The new attempt was not started. Try again.': 'La nouvelle tentative n’a pas démarré. Réessayez.',
  'Sends to {host}': 'Envoie à {host}',
  'The request, and how to check its signature': 'La requête, et comment vérifier sa signature',
  'Notes that did not arrive': 'Notes qui ne sont pas arrivées',
  'Every note arrived.': 'Toutes les notes sont arrivées.',
  'Written {when}': 'Écrite {when}',
  '1 attempt': '1 tentative',
  '{count} attempts': '{count} tentatives',
  'Fruitback stopped trying.': 'Fruitback a arrêté d’essayer.',
  'Next attempt {when}': 'Prochaine tentative {when}',
  'Try now': 'Essayer maintenant',
  'Its sites keep their notes in the workspace, and the notes that waited are not sent.':
    'Ses sites gardent leurs notes dans l’espace de travail, et les notes qui attendaient ne sont pas envoyées.',
  'You declined access in Linear, so it is not connected. Press Connect to try again.':
    'Vous avez refusé l’accès dans Linear : il n’est donc pas connecté. Appuyez sur Connecter pour réessayer.',
  'Fruitback could not start the connection to Linear. Try again.':
    'Fruitback n’a pas pu démarrer la connexion à Linear. Réessayez.',
  'Going to Linear…': 'Direction Linear…',
  'Use an API key': 'Utiliser une clé d’API',
  'Workspace {name}': 'Espace de travail {name}',
  'Connected to the workspace {name}': 'Connecté à l’espace de travail {name}',
  'Google did not sign you in: the access was declined. Try again, or use an email link.':
    'Google ne vous a pas connecté : l’accès a été refusé. Réessayez, ou utilisez un lien par e-mail.',
  'Google has no verified address for this account. Use an email link.':
    'Google n’a pas d’adresse vérifiée pour ce compte. Utilisez un lien par e-mail.',
  'The sign-in with Google did not finish. Try again, or use an email link.':
    'La connexion avec Google n’a pas abouti. Réessayez, ou utilisez un lien par e-mail.',
  'Not set up': 'Non configuré',
  'Not known: reload the page': 'Inconnu : rechargez la page',
  'Where you are signed in': 'Où vous êtes connecté',
  'Console · this browser': 'Console · ce navigateur',
  'Active now': 'Actif maintenant',
  'Sign out': 'Se déconnecter',
  'This Fruitback sends no sign-in link by e-mail. For now only its owner signs in, with a link that the person who runs it creates. Everybody else can sign in once it sends e-mail, or offers GitHub or Google.':
    'Ce Fruitback n’envoie pas de lien de connexion par e-mail. Seul son propriétaire se connecte pour l’instant, avec un lien que crée la personne qui l’exploite. Les autres pourront se connecter quand il enverra des e-mails, ou proposera GitHub ou Google.',
  'Nobody can sign in to this Fruitback yet: its sign-in is not set up. The person who runs it has one setting to add.':
    'Personne ne peut encore se connecter à ce Fruitback : sa connexion n’est pas configurée. La personne qui l’exploite a un réglage à ajouter.',
  'Another account is signed in in this browser': 'Un autre compte est connecté dans ce navigateur',
  'You were signed out': 'Vous avez été déconnecté',
  'This tab was open for another account, so it stopped: nothing was sent from it. Load it again to go on.':
    'Cet onglet était ouvert pour un autre compte, il s’est donc arrêté : rien n’en est parti. Rechargez-le pour continuer.',
  'Your session ended while this tab was away, so it stopped: nothing was sent from it.':
    'Votre session a pris fin pendant que cet onglet était de côté, il s’est donc arrêté : rien n’en est parti.',
  'What you were writing, to copy:': 'Ce que vous étiez en train d’écrire, à copier :',
  'Load the console again': 'Recharger la console',
  'You are still signed in: Fruitback did not confirm the sign-out. Try again.':
    'Vous êtes toujours connecté : Fruitback n’a pas confirmé la déconnexion. Réessayez.',
  'Delete the workspace': 'Supprimer l’espace de travail',
  '{workspace} was deleted. Every instance admin reads it on the page Instance.':
    '{workspace} a été supprimé. Chaque administrateur de l’instance le lit sur la page Instance.',
  'This is not the name of the workspace. Type it as it is written, capitals included.':
    'Ce n’est pas le nom de l’espace de travail. Tapez-le tel qu’il est écrit, majuscules comprises.',
  'This workspace no longer exists. Another admin or its owner may have deleted it. Reload the page.':
    'Cet espace de travail n’existe plus. Un autre administrateur ou son propriétaire l’a peut-être supprimé. Rechargez la page.',
  'This deletes {workspace} for good: its sites, members, invitations, connectors and the notes Fruitback keeps. Issues already in its trackers stay, and its people keep their accounts. Every instance admin sees that you did it.':
    'Cela supprime {workspace} définitivement : ses sites, ses membres, ses invitations, ses connecteurs et les notes que Fruitback garde. Les tickets déjà dans ses outils de suivi y restent, et ses membres gardent leur compte. Chaque administrateur de l’instance voit que vous l’avez fait.',
  'Type {workspace} to confirm': 'Tapez {workspace} pour confirmer',
  'This person owns a workspace alone now. Read Users again, and change its owner first.':
    'Cette personne possède maintenant seule un espace de travail. Rouvrez Utilisateurs, et changez d’abord son propriétaire.',
  'This is not the address of the account. Type it as it is written.':
    'Ce n’est pas l’adresse du compte. Tapez-la telle qu’elle est écrite.',
  'You cannot delete your own account. Another instance admin can.':
    'Vous ne pouvez pas supprimer votre propre compte. Un autre administrateur de l’instance le peut.',
  'The last instance admin cannot be deleted. Name another admin first.':
    'Le dernier administrateur de l’instance ne peut pas être supprimé. Nommez d’abord un autre administrateur.',
  'This account no longer exists. Reload the page.': 'Ce compte n’existe plus. Rechargez la page.',
  'The account was not deleted. Try again.': 'Le compte n’a pas été supprimé. Réessayez.',
  '{name} owns these workspaces alone. Change the owner of each, or delete it, before the account.':
    '{name} possède seul ces espaces de travail. Changez le propriétaire de chacun, ou supprimez-le, avant le compte.',
  'Type {email} to confirm': 'Tapez {email} pour confirmer',
  "Delete {name}'s account": 'Supprimer le compte de {name}',
  "This deletes {name}'s account for good. They are signed out everywhere and leave every workspace. Their notes stay, signed as a former member. The owners of their workspaces see that you did it.":
    'Cela supprime le compte de {name} définitivement. Cette personne est déconnectée partout et quitte chaque espace de travail. Ses notes restent, signées comme ancien membre. Les propriétaires de ses espaces de travail voient que vous l’avez fait.',
  "{name}'s account was deleted. Their notes stay.": 'Le compte de {name} a été supprimé. Ses notes restent.',
  'Change a role': 'Changer un rôle',
  'Change the role of {name}': 'Changer le rôle de {name}',
  'New role': 'Nouveau rôle',
  '{name} becomes {role} of {workspace} at once. The owners of {workspace} see that you did it.':
    '{name} devient {role} de {workspace} tout de suite. Les propriétaires de {workspace} voient que vous l’avez fait.',
  'Change the role': 'Changer le rôle',
  'This is the last owner of the workspace. Make somebody else its owner first.':
    'C’est le dernier propriétaire de l’espace de travail. Nommez d’abord un autre propriétaire.',
  'This person is no longer a member of the workspace. Reload the page.':
    'Cette personne n’est plus membre de l’espace de travail. Rechargez la page.',
  'This person is in every workspace already.': 'Cette personne est déjà dans chaque espace de travail.',
  'The owners of each workspace listed here see that you read the list.':
    'Les propriétaires de chaque espace de travail de cette liste voient que vous l’avez lue.',
  'Add to a workspace': 'Ajouter à un espace de travail',
  'Add {name} to a workspace': 'Ajouter {name} à un espace de travail',
  '{name} joins {workspace} as {role} at once. The owners of {workspace} see that you did it.':
    '{name} rejoint {workspace} comme {role} tout de suite. Les propriétaires de {workspace} voient que vous l’avez fait.',
  'Add to the workspace': 'Ajouter à l’espace de travail',
  'This person is a member of the workspace already.': 'Cette personne est déjà membre de l’espace de travail.',
  'Nobody was added. Try again.': 'Personne n’a été ajouté. Réessayez.',
  '{workspace} was created, owned by {email}.': '{workspace} a été créé, et appartient à {email}.',
  'Add someone': 'Ajouter quelqu’un',
  'Add someone to {workspace}': 'Ajouter quelqu’un à {workspace}',
  'Address of their account': 'Adresse de son compte',
  '{email} joins {workspace} as {role} at once. The owners of {workspace} see that you did it.':
    '{email} rejoint {workspace} comme {role} tout de suite. Les propriétaires de {workspace} voient que vous l’avez fait.',
  'This person': 'Cette personne',
  'Add to {workspace}': 'Ajouter à {workspace}',
  'No account has this address. Use « Invite someone » for a person with no account.':
    'Aucun compte n’a cette adresse. Utilisez « Inviter quelqu’un » pour une personne sans compte.',
  'This is not an e-mail address. Type one like name@company.com.':
    'Ce n’est pas une adresse e-mail. Saisissez-en une comme nom@entreprise.com.',
  '{email} was added to {workspace}.': '{email} a été ajouté à {workspace}.',
  'Invite someone to {workspace}': 'Inviter quelqu’un dans {workspace}',
  'Their e-mail address': 'Son adresse e-mail',
  '{email} is invited to {workspace} as {role}, for 7 days, in your name. The owners of {workspace} see that you did it.':
    '{email} est invité dans {workspace} comme {role}, pour 7 jours, en votre nom. Les propriétaires de {workspace} voient que vous l’avez fait.',
  'Send the invitation': 'Envoyer l’invitation',
  'This address has an account. Use « Add someone » instead.':
    'Cette adresse a un compte. Utilisez plutôt « Ajouter quelqu’un ».',
  'This address is invited to the workspace already.': 'Cette adresse est déjà invitée dans l’espace de travail.',
  'Nobody was invited. Try again.': 'Personne n’a été invité. Réessayez.',
  'An invitation was sent to {email}.': 'Une invitation a été envoyée à {email}.',
  '{email} is invited. No message left: send them {link}':
    '{email} est invité. Aucun message n’est parti : envoyez-lui {link}',
  'Change the owner': 'Changer le propriétaire',
  'Change the owner of {workspace}': 'Changer le propriétaire de {workspace}',
  'Address of the new owner': 'Adresse du nouveau propriétaire',
  '{email} becomes the owner of {workspace} at once. The owners of before become admins: they keep the workspace. The owners see that you did it.':
    '{email} devient propriétaire de {workspace} tout de suite. Les propriétaires d’avant deviennent administrateurs : ils gardent l’espace de travail. Les propriétaires voient que vous l’avez fait.',
  'Make them the owner': 'En faire le propriétaire',
  'No account has this address. Invite them first, then make them the owner.':
    'Aucun compte n’a cette adresse. Invitez d’abord cette personne, puis faites-en le propriétaire.',
  'This account is suspended. Restore its access first.': 'Ce compte est suspendu. Rétablissez d’abord son accès.',
  'The owner did not change. Try again.': 'Le propriétaire n’a pas changé. Réessayez.',
  '{email} owns {workspace} now.': '{email} est maintenant propriétaire de {workspace}.',
  '{email} owned {workspace} already.': '{email} était déjà propriétaire de {workspace}.',
  'New workspace': 'Nouvel espace de travail',
  'Name of the workspace': 'Nom de l’espace de travail',
  'Address of its owner': 'Adresse de son propriétaire',
  'The workspace is created at once, and {email} owns it. They see that you created it.':
    'L’espace de travail est créé tout de suite, et appartient à {email}. Cette personne voit que vous l’avez créé.',
  'its owner': 'son propriétaire',
  'Create the workspace': 'Créer l’espace de travail',
  'No account has this address. The owner signs in once first.':
    'Aucun compte n’a cette adresse. Le propriétaire se connecte d’abord une fois.',
  'This workspace is suspended. Restore it first.': 'Cet espace de travail est suspendu. Rétablissez-le d’abord.',
  'This workspace no longer exists, or you are no longer an instance admin. Reload the page.':
    'Cet espace de travail n’existe plus, ou vous n’êtes plus administrateur de l’instance. Rechargez la page.',
  'Deleted workspaces': 'Espaces de travail supprimés',
  'Deleted by an instance admin. Their owners cannot read this: the workspace is gone.':
    'Supprimés par un administrateur de l’instance. Leurs propriétaires ne peuvent pas le lire : l’espace de travail n’existe plus.',
  'The deleted workspaces did not load.': 'Les espaces de travail supprimés ne se sont pas chargés.',
  'No workspace was deleted.': 'Aucun espace de travail n’a été supprimé.',
  'Workspaces deleted by an instance admin': 'Espaces de travail supprimés par un administrateur de l’instance',
  'Deleted by': 'Supprimé par',
  'What went': 'Ce qui a disparu',
  Deleted: 'Supprimé le',
  'A workspace': 'Un espace de travail',
  '1 kept note': '1 note gardée',
  '{count} kept notes': '{count} notes gardées',
  'Sites, members and pin positions go. Items in your trackers stay there.':
    'Les sites, les membres et la position des repères disparaissent. Les éléments dans vos outils de suivi y restent.',
  'Keep it': 'Le garder',
  'Delete {workspace}': 'Supprimer {workspace}',

  'An issue per note, in one repository. The files of a note do not go: GitHub takes none by its API.':
    'Un ticket par note, dans un dépôt. Les fichiers d’une note ne partent pas : GitHub n’en prend aucun par son API.',
  // FRU-361: GitHub, connected with its App.
  'GitHub Issues': 'GitHub Issues',
  'Installed on {account}': 'Installée sur {account}',
  'Going to GitHub…': 'Direction GitHub…',
  'The operator of this Fruitback has not set up the GitHub App.':
    'L’opérateur de ce Fruitback n’a pas configuré l’application GitHub.',
  'GitHub was not connected yet: an owner of the organisation must approve the App. After the approval, connect GitHub again.':
    'GitHub n’est pas encore connecté : un propriétaire de l’organisation doit approuver l’application. Après l’approbation, connectez GitHub de nouveau.',
  'Another workspace already receives the notes of this installation. Disconnect it there, or install the App on another account.':
    'Un autre espace de travail reçoit déjà les notes de cette installation. Déconnectez-la là-bas, ou installez l’application sur un autre compte.',
  'GitHub was not connected: your GitHub account does not reach this installation. Ask an owner of the organisation to connect it.':
    'GitHub n’a pas été connecté : votre compte GitHub n’a pas accès à cette installation. Demandez à un propriétaire de l’organisation de la connecter.',
  'GitHub was not connected: the GitHub App of this Fruitback is not set up correctly. Contact the operator of this Fruitback.':
    'GitHub n’a pas été connecté : l’application GitHub de ce Fruitback est mal configurée. Contactez l’opérateur de ce Fruitback.',
  'GitHub was not connected. Start again from « Connect ».':
    'GitHub n’a pas été connecté. Recommencez depuis « Connecter ».',
  'GitHub sent you back without a start from this workspace, so nothing was connected. If you installed the App on github.com, press « Connect » here and choose the same account.':
    'GitHub vous a renvoyé ici sans départ depuis cet espace de travail : rien n’a été connecté. Si vous avez installé l’application sur github.com, appuyez ici sur « Connecter » et choisissez le même compte.',
  'GitHub sent you back, but nothing was connected. Only an owner or an admin of a workspace connects GitHub, from the Connectors of that workspace.':
    'GitHub vous a renvoyé ici, mais rien n’a été connecté. Seul un propriétaire ou un administrateur d’un espace de travail connecte GitHub, depuis les Connecteurs de cet espace de travail.',
  'This Fruitback has no GitHub App. Its operator must set one up.':
    'Ce Fruitback n’a pas d’application GitHub. Son opérateur doit en configurer une.',
  'Fruitback could not start the connection to GitHub. Try again.':
    'Fruitback n’a pas pu démarrer la connexion à GitHub. Réessayez.',
  'GitHub refuses this installation since {when}, and the notes of its sites do not reach GitHub. Disconnect it, then connect GitHub again.':
    'GitHub refuse cette installation depuis {when}, et les notes de ses sites n’arrivent pas dans GitHub. Déconnectez-la, puis connectez GitHub de nouveau.',
  'Since {when}, GitHub refuses a repository that a site sends to, and its notes do not reach GitHub. On GitHub, give the App access to that repository, or choose another one here.':
    'Depuis {when}, GitHub refuse un dépôt vers lequel un site envoie, et ses notes n’arrivent pas dans GitHub. Sur GitHub, donnez à l’application l’accès à ce dépôt, ou choisissez-en un autre ici.',
  'The GitHub App is no longer installed on {account}, and since {when} the notes of its sites do not reach GitHub. Disconnect it, then connect GitHub again.':
    'L’application GitHub n’est plus installée sur {account}, et depuis {when} les notes de ses sites n’arrivent pas dans GitHub. Déconnectez-la, puis connectez GitHub de nouveau.',
  'Open the App on GitHub': 'Ouvrir l’application sur GitHub',
  '{repository} is public: each note of this site becomes an issue that anybody can read.':
    '{repository} est public : chaque note de ce site devient un ticket que tout le monde peut lire.',
  'The GitHub App, installed on {account}': 'L’application GitHub, installée sur {account}',
  'Its sites keep their notes in the workspace again. The issues already on GitHub stay there, and the App stays installed until you remove it on GitHub.':
    'Ses sites gardent de nouveau leurs notes dans l’espace de travail. Les tickets déjà dans GitHub y restent, et l’application reste installée tant que vous ne la retirez pas sur GitHub.',
  'The App reaches no repository of {account}. On GitHub, give it access to one.':
    'L’application n’a accès à aucun dépôt de {account}. Sur GitHub, donnez-lui accès à l’un d’eux.',
  'Each note becomes an issue of the repository. Its files do not go: GitHub takes none by its API.':
    'Chaque note devient un ticket du dépôt. Ses fichiers ne partent pas : GitHub n’en prend aucun par son API.',
  'POST each note to your own endpoint, with an address of one hour for each of its files.':
    'Chaque note envoyée en POST à votre propre adresse, avec une adresse valable une heure pour chacun de ses fichiers.',
  'Linear refused this key. Copy it again from Linear, in Settings, then Security and access.':
    'Linear a refusé cette clé. Copiez-la de nouveau depuis Linear, dans Settings, puis Security and access.',
  'This Fruitback cannot keep a key yet. Its operator must set FRUITBACK_SECRETS_KEY.':
    'Ce Fruitback ne peut pas encore garder de clé. Son opérateur doit définir FRUITBACK_SECRETS_KEY.',
  'Linear knows this key, and it may not list your teams. Create a key with read and write access, then try again.':
    'Linear connaît cette clé, mais elle ne peut pas lister vos équipes. Créez une clé avec accès en lecture et en écriture, puis réessayez.',
  'Only an owner or an admin of the workspace adds a connector.':
    'Seul un propriétaire ou un administrateur de l’espace de travail ajoute un connecteur.',
  'Fruitback hit an error. Try again in a moment.': 'Fruitback a rencontré une erreur. Réessayez dans un instant.',
  'Fruitback could not be reached. Check your connection, then try again.':
    'Fruitback est injoignable. Vérifiez votre connexion, puis réessayez.',
  'Fruitback could not be reached. Check your connection.': 'Fruitback est injoignable. Vérifiez votre connexion.',
  'Fruitback hit an error.': 'Fruitback a rencontré une erreur.',
  'Linear did not answer just now. Your key is not kept: try again in a minute.':
    'Linear n’a pas répondu. Votre clé n’est pas gardée : réessayez dans une minute.',
  Connectors: 'Connecteurs',
  'Your connectors': 'Vos connecteurs',
  Connected: 'Connecté',
  'Key of {person}': 'Clé de {person}',
  'Add a connector': 'Ajouter un connecteur',
  'New connector': 'Nouveau connecteur',
  Close: 'Fermer',
  'An issue per note, in the team you choose.': 'Un ticket par note, dans l’équipe que vous choisissez.',
  'An owner or an admin adds a connector': 'Un propriétaire ou un administrateur ajoute un connecteur',
  'The key could not be kept just now. Try again.': 'La clé n’a pas pu être gardée. Réessayez.',
  'Linear API key': 'Clé d’API Linear',
  'A personal API key, from Linear, Settings, Security and access. Fruitback keeps it encrypted.':
    'Une clé d’API personnelle, depuis Linear, Settings, Security and access. Fruitback la garde chiffrée.',
  'Checking…': 'Vérification…',
  Connect: 'Connecter',
  Cancel: 'Annuler',
  'Needs attention': 'Action requise',
  'Linear refuses this connection since {when}, and the notes of its sites do not reach Linear. Disconnect it, then connect Linear again.':
    'Linear refuse cette connexion depuis {when}, et les notes de ses sites n’arrivent pas dans Linear. Déconnectez-la, puis connectez Linear de nouveau.',
  'Since {when}, Linear refuses what Fruitback asks with this key, and the notes of its sites do not reach Linear. Disconnect it, then connect Linear with a key that has read and write access.':
    'Depuis {when}, Linear refuse ce que Fruitback demande avec cette clé, et les notes de ses sites n’arrivent pas dans Linear. Déconnectez-la, puis connectez Linear avec une clé qui a les droits de lecture et d’écriture.',
  'Linear ended this connection, and since {when} the notes of its sites do not reach Linear.':
    'Linear a mis fin à cette connexion, et depuis {when} les notes de ses sites n’arrivent pas dans Linear.',
  'Linear refuses this connection since {when}, and the notes of its sites do not reach Linear.':
    'Linear refuse cette connexion depuis {when}, et les notes de ses sites n’arrivent pas dans Linear.',
  'Reconnect it: its sites and its settings stay as they are.':
    'Reconnectez-la : ses sites et ses réglages restent tels quels.',
  'An owner or an admin of the workspace can reconnect it here.':
    'Un propriétaire ou un administrateur de l’espace de travail peut la reconnecter ici.',
  'Reconnect Linear': 'Reconnecter Linear',
  'Linear is connected again. Its sites send their notes to the same places.':
    'Linear est de nouveau connecté. Ses sites envoient leurs notes aux mêmes endroits.',
  'This connector did not change: you chose another workspace of Linear at Linear. Reconnect it, and choose its workspace of Linear.':
    'Ce connecteur n’a pas changé : vous avez choisi un autre espace Linear chez Linear. Reconnectez-le, et choisissez son espace Linear.',
  '{count} site': '{count} site',
  '{count} sites': '{count} sites',
  'This connector is still connected. Try again.': 'Ce connecteur est toujours connecté. Réessayez.',
  'Connected with the key of {person}': 'Connecté avec la clé de {person}',
  'This workspace has no site yet.': 'Cet espace de travail n’a pas encore de site.',
  '{team}, no project': '{team}, sans projet',

  Owner: 'Propriétaire',
  Admin: 'Administrateur',
  Member: 'Membre',
  Guest: 'Invité',
  Members: 'Membres',
  'Invite someone': 'Inviter quelqu’un',
  Email: 'E-mail',
  Invite: 'Inviter',
  'Invitation sent to {email}. You can also send them this link:':
    'Invitation envoyée à {email}. Vous pouvez aussi lui envoyer ce lien :',
  'Invitation kept for {email}. Send them this link:': 'Invitation gardée pour {email}. Envoyez-lui ce lien :',
  'They open it, sign in with {email}, and join. The link alone opens nothing.':
    'La personne l’ouvre, se connecte avec {email}, et rejoint l’espace de travail. Le lien seul n’ouvre rien.',
  'Their first note, in two minutes:': 'Sa première note, en deux minutes :',
  'How to leave a note': 'Comment laisser une note (en anglais)',
  'Copy the link': 'Copier le lien',
  'The browser refused the copy. Select the link above and copy it by hand.':
    'Le navigateur a refusé la copie. Sélectionnez le lien ci-dessus et copiez-le à la main.',
  'Shared ones': 'Partagés',
  'Remove {name}': 'Retirer {name}',
  '{name} leaves the workspace, and their extension stops reading its sites. Their notes stay.':
    '{name} quitte l’espace de travail, et son extension cesse de lire ses sites. Ses notes restent.',
  'Invitation sent': 'Invitation envoyée',
  'Invitation kept': 'Invitation gardée',
  'Search members': 'Chercher dans les membres',
  'No invitation matches this search.': 'Aucune invitation ne correspond à cette recherche.',
  'Pages of members': 'Pages de membres',
  'Pages of invitations': 'Pages d’invitations',
  Joined: 'Arrivée',
  'Cancel the invitation of {email}': 'Annuler l’invitation de {email}',
  'The message already sent no longer lets {email} join.':
    'Le message déjà envoyé ne permet plus à {email} de rejoindre l’espace de travail.',
  'Type the full address of the person, like name@company.com.':
    'Tapez l’adresse complète de la personne, comme nom@entreprise.com.',
  'This person is already a member of the workspace.': 'Cette personne est déjà membre de l’espace de travail.',
  'This address is invited already. Send the invitation again from its row.':
    'Cette adresse est déjà invitée. Renvoyez l’invitation depuis sa ligne.',
  'Invitation kept for {email}, but no message was sent: too many invitation messages went in a short time. Send them this link:':
    'Invitation gardée pour {email}, mais aucun message n’est parti : trop de messages d’invitation sont partis en peu de temps. Envoyez-lui ce lien :',
  'The invitation is kept, but its message did not leave. Send it again from its row.':
    'L’invitation est gardée, mais son message n’est pas parti. Renvoyez-la depuis sa ligne.',
  'A workspace has a hundred invitations waiting at most. Cancel some first.':
    'Un espace de travail a au plus cent invitations en attente. Annulez-en d’abord.',
  'Only an owner or an admin of the workspace invites.':
    'Seul un propriétaire ou un administrateur de l’espace de travail invite.',
  'The invitation was not sent. Try again.': 'L’invitation n’a pas été envoyée. Réessayez.',
  'The invitation was not cancelled. Try again.': 'L’invitation n’a pas été annulée. Réessayez.',
  'This member was not removed. Try again.': 'Ce membre n’a pas été retiré. Réessayez.',
  'The last owner of a workspace stays in it.': 'Le dernier propriétaire d’un espace de travail y reste.',
  'Only an owner removes an owner.': 'Seul un propriétaire retire un propriétaire.',
  'Only an owner or an admin of the workspace changes its members.':
    'Seul un propriétaire ou un administrateur de l’espace de travail change ses membres.',
  // FRU-691: the dense table, the tab « Invitations » and the dialog « Invite people ».
  '(you)': '(vous)',
  'Members and invitations': 'Membres et invitations',
  'Last active': 'Dernière activité',
  'Role of {name}': 'Rôle de {name}',
  '{role}, role of {name}': '{role}, rôle de {name}',
  'Actions for {name}': 'Actions pour {name}',
  'Actions for {email}': 'Actions pour {email}',
  'Remove from workspace': 'Retirer de l’espace de travail',
  'Make {name} an admin': 'Faire de {name} un administrateur',
  'Make {name} a member': 'Faire de {name} un membre',
  '{name} reads every site of the workspace, not only the sites shared with them.':
    '{name} lit tous les sites de l’espace de travail, et plus seulement les sites partagés avec cette personne.',
  'Only an owner changes the role of an owner.': 'Seul un propriétaire change le rôle d’un propriétaire.',
  'The last owner of a workspace stays its owner.': 'Le dernier propriétaire d’un espace de travail le reste.',
  'The role was not changed. Try again.': 'Le rôle n’a pas été changé. Réessayez.',
  Message: 'Message',
  Expires: 'Expire le',
  'Resend invitation': 'Renvoyer l’invitation',
  'Copy invite link': 'Copier le lien d’invitation',
  'Cancel invitation': 'Annuler l’invitation',
  'The link is copied. Send it to them.': 'Le lien est copié. Envoyez-le à la personne.',
  'No invitation waits.': 'Aucune invitation n’attend.',
  'Invite people': 'Inviter des personnes',
  Emails: 'E-mails',
  'name@company.com, another@company.com': 'nom@entreprise.com, autre@entreprise.com',
  'Not an address, so not sent: {typed}': 'Pas une adresse, donc pas envoyé : {typed}',
  'Sites, members, connectors': 'Sites, membres, connecteurs',
  'Sees and leaves notes': 'Voit et laisse des notes',
  'Only the site you pick': 'Seulement le site choisi',
  'Send invites': 'Envoyer les invitations',
  'Send 1 invite': 'Envoyer 1 invitation',
  'Send {count} invites': 'Envoyer {count} invitations',
  'Invitations sent to {emails}. You can also send them this link:':
    'Invitations envoyées à {emails}. Vous pouvez aussi leur envoyer ce lien :',
  'Invitations kept for {emails}. Send them this link:': 'Invitations gardées pour {emails}. Envoyez-leur ce lien :',
  'Invitations kept for {emails}, but no message was sent: too many invitation messages went in a short time. Send them this link:':
    'Invitations gardées pour {emails}, mais aucun message n’est parti : trop de messages d’invitation sont partis en peu de temps. Envoyez-leur ce lien :',
  'They open it, sign in with the address that was invited, and join. The link alone opens nothing.':
    'La personne l’ouvre, se connecte avec l’adresse invitée, et rejoint l’espace de travail. Le lien seul n’ouvre rien.',

  Invitations: 'Invitations',
  'This invitation was cancelled, or it ended. Ask for another one.':
    'Cette invitation a été annulée, ou elle a pris fin. Demandez-en une autre.',
  'Your answer was not sent. Try again.': 'Votre réponse n’est pas partie. Réessayez.',
  'Sign in with the address the invitation was sent to, and it shows here.':
    'Connectez-vous avec l’adresse à laquelle l’invitation a été envoyée, et elle s’affiche ici.',
  'Your invitations are safe.': 'Vos invitations ne sont pas perdues.',
  'No invitation waits for {email}. An invitation sent to another address shows to that address only.':
    'Aucune invitation n’attend {email}. Une invitation envoyée à une autre adresse ne s’affiche qu’à cette adresse.',
  'Go to the console': 'Aller à la console',
  Decline: 'Refuser',
  'Joining…': 'Arrivée…',
  'Join {workspace}': 'Rejoindre {workspace}',
  Person: 'Personne',
  Role: 'Rôle',
  Sites: 'Sites',
  'Every site': 'Tous les sites',

  Workspace: 'Espace de travail',
  Install: 'Installer',
  'That is not an e-mail address. Check it and send again.':
    'Ce n’est pas une adresse e-mail. Vérifiez-la et renvoyez.',
  'Several links went to this address already. Use the last one, or wait fifteen minutes.':
    'Plusieurs liens sont déjà partis vers cette adresse. Utilisez le dernier, ou attendez quinze minutes.',
  'GitHub did not sign you in: the access was declined. Try again, or use an email link.':
    'GitHub ne vous a pas connecté : l’accès a été refusé. Réessayez, ou utilisez un lien par e-mail.',
  'GitHub has no verified primary address for this account. Verify it on GitHub, or use an email link.':
    'GitHub n’a pas d’adresse principale vérifiée pour ce compte. Vérifiez-la sur GitHub, ou utilisez un lien par e-mail.',
  'The sign-in with GitHub did not finish. Try again, or use an email link.':
    'La connexion avec GitHub n’a pas abouti. Réessayez, ou utilisez un lien par e-mail.',
  'The access was declined. Try again, or use an email link.':
    'L’accès a été refusé. Réessayez, ou utilisez un lien par e-mail.',
  'The sign-in started in another browser, or too long ago. Start it again from here.':
    'La connexion a commencé dans un autre navigateur, ou il y a trop longtemps. Recommencez-la depuis cette page.',
  'This Fruitback accepts invited people only. Ask an owner of a workspace for an invitation, then sign in with the address it went to.':
    'Ce Fruitback n’accepte que les personnes invitées. Demandez une invitation au propriétaire d’un espace de travail, puis connectez-vous avec l’adresse qui l’a reçue.',
  'The provider has no verified address for this account. Verify it there, or use an email link.':
    'Le fournisseur n’a pas d’adresse vérifiée pour ce compte. Vérifiez-la chez lui, ou utilisez un lien par e-mail.',
  'The provider gave no address for this account. Use an email link.':
    'Le fournisseur n’a donné aucune adresse pour ce compte. Utilisez un lien par e-mail.',
  'This way to sign in is not set up on this Fruitback. Use an email link.':
    'Cette façon de se connecter n’est pas configurée sur ce Fruitback. Utilisez un lien par e-mail.',
  'The sign-in did not finish. Try again, or use an email link.':
    'La connexion n’a pas abouti. Réessayez, ou utilisez un lien par e-mail.',
  'The link could not be sent just now. Try again in a minute.':
    'Le lien n’a pas pu être envoyé. Réessayez dans une minute.',
  'Sending…': 'Envoi…',
  Continue: 'Continuer',
  'Continue with Google': 'Continuer avec Google',
  'Continue with GitHub': 'Continuer avec GitHub',
  'Work email': 'E-mail professionnel',
  'Workspace name': 'Nom de l’espace de travail',
  'Check your inbox': 'Regardez votre boîte de réception',
  'Use another address': 'Utiliser une autre adresse',
  'A workspace needs a name of one line, up to 80 characters.':
    'Un espace de travail a besoin d’un nom d’une ligne, de 80 caractères au plus.',
  'Paste the full address of the site, starting with https://.':
    'Collez l’adresse complète du site, en commençant par https://.',
  'Site address': 'Adresse du site',
  Script: 'Script',
  'Paste it before the closing body tag of the site.': 'Collez-le avant la balise body fermante du site.',
  Copied: 'Copié',
  'Copy the script': 'Copier le script',
  Extension: 'Extension',
  'Nothing to change on the site. Connect this browser, then click the Fruitback icon on the page that opens.':
    'Rien à changer sur le site. Connectez ce navigateur, puis cliquez sur l’icône Fruitback dans la page qui s’ouvre.',
  'Connect this browser': 'Connecter ce navigateur',
  'A page opened in a new tab. If it did not, open': 'Une page s’est ouverte dans un nouvel onglet. Sinon, ouvrez',
  'this link': 'ce lien',
  ': it works once, for fifteen minutes.': ' : il fonctionne une fois, pendant quinze minutes.',
  'This browser was not connected. Try again.': 'Ce navigateur n’a pas été connecté. Réessayez.',

  'You are not signed in yet': 'Vous n’êtes pas encore connecté',
  'Your link still works.': 'Votre lien fonctionne toujours.',
  'This link no longer works': 'Ce lien ne fonctionne plus',
  'Signing you in…': 'Connexion en cours…',

  'The connectors and their sites did not load.': 'Les connecteurs et leurs sites ne se sont pas chargés.',
  'The sites did not load.': 'Les sites ne se sont pas chargés.',
  'This list did not load.': 'Cette liste ne s’est pas chargée.',
  Remove: 'Retirer',
  'Only an owner or an admin of the workspace adds a site.':
    'Seul un propriétaire ou un administrateur de l’espace de travail ajoute un site.',
  'The site was not added. Try again.': 'Le site n’a pas été ajouté. Réessayez.',
  'The workspace was not created. Try again.': 'L’espace de travail n’a pas été créé. Réessayez.',
  'Only an owner or an admin of the workspace removes a site.':
    'Seul un propriétaire ou un administrateur de l’espace de travail retire un site.',
  'This site is still here. Try again.': 'Ce site est toujours là. Réessayez.',
  'The browser refused the copy. Select the script above and copy it by hand.':
    'Le navigateur a refusé la copie. Sélectionnez le script ci-dessus et copiez-le à la main.',
  'The browser refused the copy. Select the secret above and copy it by hand.':
    'Le navigateur a refusé la copie. Sélectionnez le secret ci-dessus et copiez-le à la main.',
  'Only the owner of the workspace deletes it.': 'Seul le propriétaire de l’espace de travail le supprime.',
  'The workspace was not deleted. Try again.': 'L’espace de travail n’a pas été supprimé. Réessayez.',
  'Remove {site}': 'Retirer {site}',
  'Add a site': 'Ajouter un site',
  'Preview of {site}': 'Aperçu de {site}',
  'The sites did not load': 'Les sites ne se sont pas chargés',
  'Your sites and notes are safe.': 'Vos sites et vos notes ne sont pas perdus.',
  'No site yet': 'Aucun site pour l’instant',
  "Paste the address of a site you review. Staging, a preview build or a client's live site: any page of it will do.":
    'Collez l’adresse d’un site que vous relisez. Un staging, une preview ou le site en ligne d’un client : n’importe laquelle de ses pages convient.',
  'An owner or an admin of {workspace} adds its first site.':
    'Un propriétaire ou un admin de {workspace} ajoute son premier site.',
  'Notes go to': 'Les notes vont vers',
  'Connect a tracker': 'Connecter un outil de suivi',
  '{site} keeps its notes in Fruitback.': '{site} garde ses notes dans Fruitback.',
  '{count} sites keep their notes in Fruitback.': '{count} sites gardent leurs notes dans Fruitback.',
  '1 not delivered yet: see the notes of {site}': '1 pas encore livrée : voir les notes de {site}',
  '{count} not delivered yet: see the notes of {site}': '{count} pas encore livrées : voir les notes de {site}',
  'Send again the note of {site} not delivered yet': 'Renvoyer la note de {site} pas encore livrée',
  'Send again the {count} notes of {site} not delivered yet': 'Renvoyer les {count} notes de {site} pas encore livrées',
  'No note of this site waits to be sent.': 'Aucune note de ce site n’attend d’être envoyée.',
  '1 note of this site is on its way again.': '1 note de ce site repart.',
  '{count} notes of this site are on their way again.': '{count} notes de ce site repartent.',
  'Press again to send the {count} others.': 'Appuyez de nouveau pour envoyer les {count} autres.',
  'The notes of this site were not sent again. Reload the page, then try again.':
    'Les notes de ce site n’ont pas été renvoyées. Rechargez la page, puis réessayez.',
  'Add site': 'Ajouter le site',
  'Who sees the notes?': 'Qui voit les notes ?',
  'Who can leave a note?': 'Qui peut laisser une note ?',
  'Members only': 'Membres uniquement',
  'A note needs the extension, connected by a member. In extension mode the extension holds no session, so a site you review in extension mode needs « Anyone on the page ».':
    'Une note demande l’extension, connectée par un membre. Le mode extension ne porte aucune session : un site que vous relisez en mode extension demande « Toute personne sur la page ».',
  'Anyone on the page': 'Toute personne sur la page',
  'A visitor leaves a note and cannot read it back. Your members find it.':
    'Un visiteur laisse une note et ne peut pas la relire. Vos membres la trouvent.',
  'Notes from anyone on the page': 'Notes de toute personne sur la page',
  'Notes from members only': 'Notes des membres uniquement',
  'Members of {workspace}': 'Les membres de {workspace}',
  "Visitors of the site see nothing. Right for staging and for a client's site.":
    'Les visiteurs du site ne voient rien. Convient à un staging et au site d’un client.',
  'Everyone who visits': 'Tous les visiteurs',
  'A public way to report a problem on a live site.': 'Un moyen public de signaler un problème sur un site en ligne.',
  'A tracker': 'Un outil de suivi',
  'Team {team}': 'Équipe {team}',
  'Kept in Fruitback': 'Gardées dans Fruitback',
  'More for {site}': 'Plus pour {site}',
  Settings: 'Réglages',
  '1 new': '1 nouvelle',
  '{count} new': '{count} nouvelles',
  'See the new note of {site}': 'Voir la nouvelle note de {site}',
  'See the {count} new notes of {site}': 'Voir les {count} nouvelles notes de {site}',
  '{place}, at Linear, in a new tab': '{place}, dans Linear, dans un nouvel onglet',
  'No destination matches this search.': 'Aucune destination ne correspond à cette recherche.',
  'Search the destinations': 'Chercher une destination',
  'Show {more} more ({left} left)': 'En afficher {more} de plus ({left} restantes)',
  'The site did not load': 'Le site n’a pas chargé',
  Address: 'Adresse',
  'Who sees the notes': 'Qui voit les notes',
  'Who can leave a note': 'Qui peut laisser une note',
  // FRU-604: the e-mail of a note done, a switch of the site where anybody may leave a note.
  'Offer visitors an e-mail when their note is done': 'Proposer aux visiteurs un e-mail quand leur note est faite',
  'After a note, a visitor may give an address. Fruitback writes to it once, when the note is done, then deletes it.':
    'Après une note, un visiteur peut donner une adresse. Fruitback y écrit une fois, quand la note est faite, puis l’efface.',
  'E-mail when a note is done': 'E-mail quand une note est faite',
  'Offered to visitors': 'Proposé aux visiteurs',
  Off: 'Désactivé',
  'See its notes': 'Voir ses notes',
  'See its note': 'Voir sa note',
  'See its {count} notes': 'Voir ses {count} notes',
  'Open its page': 'Ouvrir sa page',
  // FRU-689: the page of a site in tabs, its figures, its rows and its card « Install ».
  Destinations: 'Destinations',
  'Open site': 'Ouvrir le site',
  'Open site (opens in a new tab)': 'Ouvrir le site (s’ouvre dans un nouvel onglet)',
  '{count} to do or in progress': '{count} à faire ou en cours',
  Delivered: 'Livrées',
  '{share} %': '{share} %',
  'Nothing waiting to be sent': 'Rien en attente d’envoi',
  'No tracker for this site': 'Aucun outil de suivi pour ce site',
  'No note yet': 'Aucune note pour l’instant',
  'Change who sees the notes of {site}': 'Modifier qui voit les notes de {site}',
  'Change who can leave a note on {site}': 'Modifier qui peut laisser une note sur {site}',
  'Change the e-mail when a note of {site} is done': 'Modifier l’e-mail quand une note de {site} est faite',
  'Change how Fruitback is on {site}': 'Modifier comment Fruitback est sur {site}',
  'Extension and script': 'Extension et script',
  'Actions of {place}': 'Actions de {place}',
  'Notes came': 'Notes reçues',
  // FRU-721: the install seen on the site, the oldest open note, the notes of 30 days.
  Installed: 'Installé',
  'Seen on the site {when}.': 'Vu sur le site {when}.',
  'Seen with the extension {when}.': 'Vu avec l’extension {when}.',
  'oldest today': 'la plus ancienne d’aujourd’hui',
  'oldest 1 day': 'la plus ancienne a 1 jour',
  'oldest {count} days': 'la plus ancienne a {count} jours',
  'None open': 'Aucune ouverte',
  'No note in {days} days': 'Aucune note en {days} jours',
  'last {days} days': '{days} derniers jours',
  '1 not delivered in {days} days': '1 non livrée en {days} jours',
  '{count} not delivered in {days} days': '{count} non livrées en {days} jours',
  'How to put Fruitback on {site}': 'Comment mettre Fruitback sur {site}',
  'No note came through the script yet.': 'Aucune note n’est encore venue par le script.',
  'No note came through the extension yet.': 'Aucune note n’est encore venue par l’extension.',
  'Notes came through the script.': 'Des notes sont venues par le script.',
  'Notes came through the extension.': 'Des notes sont venues par l’extension.',
  'Notes came through the script. The last note of the site came {when}.':
    'Des notes sont venues par le script. La dernière note du site est venue {when}.',
  'Notes came through the extension. The last note of the site came {when}.':
    'Des notes sont venues par l’extension. La dernière note du site est venue {when}.',
  'Paste the script on the site, or connect the browser of each person who reviews it.':
    'Collez le script sur le site, ou connectez le navigateur de chaque personne qui le relit.',
  'Only an owner or an admin of the workspace sets where the notes of a site go.':
    'Seul un propriétaire ou un admin de l’espace choisit où vont les notes d’un site.',
  'Only an owner or an admin of the workspace sets these for a site.':
    'Seul un propriétaire ou un admin de l’espace règle ceci pour un site.',
  // FRU-703: the tab « Access » of a site.
  'Sections of the site': 'Sections du site',
  Overview: 'Aperçu',
  Access: 'Accès',
  'Save the access of {site}': 'Enregistrer l’accès de {site}',
  'Who sees the notes of the site, who leaves them, and what a visitor may do.':
    'Qui voit les notes du site, qui les laisse, et ce qu’un visiteur peut faire.',
  'Only an owner or an admin of the workspace changes the access of a site.':
    'Seul un propriétaire ou un admin de l’espace de travail change l’accès d’un site.',
  'Public access': 'Accès public',
  'Anyone on {site}': 'Toute personne sur {site}',
  'Read only': 'Lecture seule',
  Contribute: 'Contribuer',
  Collaborate: 'Collaborer',
  Custom: 'Personnalisé',
  'Only members see and leave notes': 'Seuls les membres voient et laissent des notes',
  'Visitors see the notes, cannot write': 'Les visiteurs voient les notes, sans écrire',
  'Visitors leave notes, edit and delete their own':
    'Les visiteurs laissent des notes, modifient et suppriment les leurs',
  "Visitors also edit and close each other's notes": 'Les visiteurs modifient et ferment aussi les notes des autres',
  // FRU-707: « Collaborate » and « On notes of others ».
  'Turn on « Hold new visitor notes » first, in Safeguards.':
    'Activez d’abord « Retenir les nouvelles notes des visiteurs », dans Garde-fous.',
  'Edit the text of the notes of others': 'Modifier le texte des notes des autres',
  'Delete the notes of others': 'Supprimer les notes des autres',
  'Change the status of the notes of others': 'Changer le statut des notes des autres',
  'Visitors act on the notes of others only when « Hold new visitor notes » is on: a member approves each note first.':
    'Les visiteurs n’agissent sur les notes des autres que si « Retenir les nouvelles notes des visiteurs » est activé : un membre approuve d’abord chaque note.',
  'Never on a note of a member. The history of the note keeps what a visitor changed, and a member puts it back.':
    'Jamais sur la note d’un membre. L’historique de la note garde ce qu’un visiteur a changé, et un membre le remet.',
  'Turn on « Hold new visitor notes » before visitors act on the notes of others.':
    'Activez « Retenir les nouvelles notes des visiteurs » avant que les visiteurs agissent sur les notes des autres.',
  'What a visitor can do': 'Ce qu’un visiteur peut faire',
  Action: 'Action',
  'On their own notes': 'Sur ses propres notes',
  'On notes of others': 'Sur les notes des autres',
  'See notes': 'Voir les notes',
  'See notes of others': 'Voir les notes des autres',
  'n/a': 's.o.',
  Reply: 'Répondre',
  'Edit the text': 'Modifier le texte',
  'Edit the text of their own notes': 'Modifier le texte de ses propres notes',
  'Delete their own notes': 'Supprimer ses propres notes',
  'Change the status': 'Changer le statut',
  'See the tracker and assignee': 'Voir l’outil de suivi et l’assigné',
  Never: 'Jamais',
  'While open': 'Tant qu’ouverte',
  Allowed: 'Autorisé',
  'All notes': 'Toutes les notes',
  Hidden: 'Masqué',
  'How a visitor is recognised': 'Comment un visiteur est reconnu',
  'A key kept in the browser. Lost if they clear it or switch device.':
    'Une clé gardée dans le navigateur. Perdue s’il l’efface ou change d’appareil.',
  'A confirmed e-mail': 'Un e-mail confirmé',
  'A link by e-mail before the first edit. Works on any device.':
    'Un lien par e-mail avant la première modification. Fonctionne sur tout appareil.',
  'Signed by your site': 'Signé par votre site',
  'Your backend signs who the visitor is. For logged-in users of your app.':
    'Votre serveur signe qui est le visiteur. Pour les personnes connectées à votre application.',
  Later: 'Plus tard',
  'What a visitor sees': 'Ce que voit un visiteur',
  Safeguards: 'Garde-fous',
  'Notes per visitor': 'Notes par visiteur',
  'Per hour, then the widget asks to wait': 'Par heure, puis le widget demande d’attendre',
  'No limit': 'Sans limite',
  '{count} / hour': '{count} / heure',
  'To approve': 'À approuver',
  'The tracker no longer has the place of this site. The note still waits.':
    'L’outil de suivi n’a plus l’emplacement de ce site. La note attend toujours.',
  'This site sends its notes nowhere yet. The note still waits.':
    'Ce site n’envoie encore ses notes nulle part. La note attend toujours.',
  'The tracker did not answer. The note still waits: try again.':
    'L’outil de suivi n’a pas répondu. La note attend toujours : réessayez.',
  'This site no longer takes notes. The note was removed.': 'Ce site ne prend plus de notes. La note a été retirée.',
  'The note did not change. Try again.': 'La note n’a pas changé. Réessayez.',
  'Rejected. The note was removed.': 'Rejetée. La note a été retirée.',
  'Approved. The note was sent.': 'Approuvée. La note a été transmise.',
  'Approved. The note was sent as {identifier}.': 'Approuvée. La note a été transmise sous {identifier}.',
  'The notes to approve did not load. Try again.': 'Les notes à approuver ne se sont pas chargées. Réessayez.',
  'No note waits for approval.': 'Aucune note n’attend d’approbation.',
  'Notes to approve': 'Notes à approuver',
  'A visitor': 'Un visiteur',
  'a visitor': 'un visiteur',
  'Approve the note of {who}': 'Approuver la note de {who}',
  'Reject the note of {who}': 'Rejeter la note de {who}',
  Approve: 'Approuver',
  Reject: 'Rejeter',
  'Hold new visitor notes': 'Retenir les nouvelles notes des visiteurs',
  'A member approves before they are sent': 'Un membre les approuve avant leur envoi',
  // FRU-706: « Signed by your site », and the key of the site.
  'This instance keeps no key of a site: FRUITBACK_SECRETS_KEY is not set.':
    'Cette instance ne garde aucune clé de site : FRUITBACK_SECRETS_KEY n’est pas défini.',
  'Copy the key now: Fruitback shows it only once, and keeps it sealed.':
    'Copiez la clé maintenant : Fruitback ne l’affiche qu’une fois, et la garde scellée.',
  'Your backend signs a short token with the key of the site. A new key stops the one before.':
    'Votre backend signe un jeton court avec la clé du site. Une nouvelle clé arrête la précédente.',
  'Make the key of the site, then save. Your backend signs a short token with it.':
    'Créez la clé du site, puis enregistrez. Votre backend signe un jeton court avec elle.',
  'Make a new key': 'Créer une nouvelle clé',
  // FRU-705: « A confirmed e-mail ».
  'This instance sends no e-mail, so it cannot confirm the address of a visitor.':
    'Cette instance n’envoie aucun e-mail : elle ne peut pas confirmer l’adresse d’un visiteur.',
  'Before their first edit or deletion, a visitor confirms an address by a link, valid 30 minutes. Fruitback keeps a digest of it, never the address.':
    'Avant sa première modification ou suppression, un visiteur confirme une adresse par un lien, valable 30 minutes. Fruitback en garde une empreinte, jamais l’adresse.',
  Docs: 'Documentation',
  'Make the key': 'Créer la clé',
  'Make the key of the site before you save « Signed by your site ».':
    'Créez la clé du site avant d’enregistrer « Signé par votre site ».',
  'Only an owner or an admin of the workspace makes the key of a site.':
    'Seul un propriétaire ou un admin de l’espace crée la clé d’un site.',
  'The key was not made. Try again.': 'La clé n’a pas été créée. Réessayez.',
  // FRU-704: « Keep every version », and the history of a note in its panel.
  'Keep every version': 'Garder chaque version',
  'Edits and deletions stay in the history': 'Les modifications et les suppressions restent dans l’historique',
  History: 'Historique',
  'edited the note': 'a modifié la note',
  'deleted the note': 'a supprimé la note',
  // FRU-707: a status in the history, and what a member puts back from it.
  'changed the status': 'a changé le statut',
  'Put this text back': 'Remettre ce texte',
  'Put this status back': 'Remettre ce statut',
  'You may not change this note.': 'Vous ne pouvez pas changer cette note.',
  'This note is done or closed: open it again with its status first.':
    'Cette note est terminée ou fermée : rouvrez-la d’abord avec son statut.',
  'Nothing was put back. Try again in a moment.': 'Rien n’a été remis. Réessayez dans un instant.',
  'Someone changed the status since the visitor did. Nothing was put back: set this status by hand if you still want it.':
    'Quelqu’un a changé le statut depuis le changement du visiteur. Rien n’a été remis : posez ce statut à la main si vous le voulez toujours.',
  Before: 'Avant',
  'Its text then': 'Son texte à ce moment',
  'Deleted notes': 'Notes supprimées',
  'Kept, then gone for good': 'Gardées, puis effacées pour de bon',
  '{count} days': '{count} jours',
  'A visitor deleted this note {when}. Fruitback erases it for good on {day}.':
    'Un visiteur a supprimé cette note {when}. Fruitback l’efface pour de bon le {day}.',
  'Its pin shows on its page again, closed.': 'Son repère revient sur sa page, fermé.',
  'This note can no longer be restored: its days ran out.':
    'Cette note ne peut plus être restaurée : son délai est passé.',
  'The note was not restored. Try again in a moment.': 'La note n’a pas été restaurée. Réessayez dans un instant.',
  'Cannot be changed once sent': 'Ne se modifie plus une fois envoyée',
  'Editable while the note is open': 'Modifiable tant que la note est ouverte',
  'The order form rejects postcodes with a space.':
    'Le formulaire de commande refuse les codes postaux avec une espace.',
  'Another visitor': 'Un autre visiteur',
  'The headline runs to three lines on a phone.': 'Le titre fait trois lignes sur un téléphone.',
  'A visitor reads the notes and leaves one.': 'Un visiteur lit les notes et en laisse une.',
  'A visitor reads the notes and leaves none.': 'Un visiteur lit les notes et n’en laisse aucune.',
  'A visitor leaves a note and cannot read it back.': 'Un visiteur laisse une note et ne peut pas la relire.',
  'A visitor sees no note and leaves none.': 'Un visiteur ne voit aucune note et n’en laisse aucune.',
  'After a note': 'Après une note',
  'Saved. The script on the site stays the same.': 'Enregistré. Le script du site reste le même.',
  'Only an owner or an admin of the workspace changes who sees the notes.':
    'Seul un propriétaire ou un admin de l’espace de travail change qui voit les notes.',
  'Who sees the notes did not change. Try again.': 'Qui voit les notes n’a pas changé. Réessayez.',
  'Remove this site': 'Retirer ce site',
  'The widget stops on this site, and the notes that Fruitback keeps for it are deleted.':
    'Le widget s’arrête sur ce site, et les notes que Fruitback garde pour lui sont supprimées.',
  'Install on {site}': 'Installer sur {site}',
  'The widget stops on {site}, and the script pasted there no longer works: adding the site again gives it a new script. The notes that Fruitback keeps for it are deleted. The notes already in a tracker stay there.':
    'Le widget s’arrête sur {site}, et le script collé là ne fonctionne plus : ajouter le site à nouveau lui donne un nouveau script. Les notes que Fruitback garde pour lui sont supprimées. Les notes déjà dans un outil de suivi y restent.',
  'Disconnect {source}': 'Déconnecter {source}',
  'No tracker yet. The notes stay in Fruitback.': 'Pas encore d’outil de suivi. Les notes restent dans Fruitback.',
  'An issue in a project, cloud or self-managed.': 'Un ticket dans un projet, cloud ou auto-hébergé.',
  'A card in the list you choose.': 'Une carte dans la liste que vous choisissez.',
  'A row in a database.': 'Une ligne dans une base de données.',
  'Tells Slack or any address when a note arrives.':
    'Prévient Slack ou n’importe quelle adresse quand une note arrive.',
  'Linear was not connected. Start again from « Connect ».':
    'Linear n’a pas été connecté. Recommencez depuis « Connecter ».',
  'Sites sending here': 'Sites qui envoient ici',
  'No site sends its notes here yet.': 'Aucun site n’envoie encore ses notes ici.',
  'Fruitback could not read the states of Linear. The statuses you set are not lost.':
    'Fruitback n’a pas pu lire les états de Linear. Les statuts que vous avez réglés ne sont pas perdus.',
  'Its sites keep their notes in the workspace again. The issues already in Linear stay there.':
    'Ses sites gardent de nouveau leurs notes dans l’espace de travail. Les tickets déjà dans Linear y restent.',
  Notes: 'Notes',
  'Help and docs': 'Aide et documentation',
  // The compact bar of FRU-684: its button under 1024 px, its foot, and the words a screen reader hears.
  Menu: 'Menu',
  "What's new": 'Nouveautés',
  '(new release)': '(nouvelle version)',
  'Extension connected in {browser}. Connect another browser':
    'Extension connectée dans {browser}. Connecter un autre navigateur',
  'failed sends:': 'envois en échec :',

  New: 'Nouveau',
  'To do': 'À faire',
  'In progress': 'En cours',
  Done: 'Terminé',
  Closed: 'Fermé',
  'This setting did not change. Try again.': 'Ce réglage n’a pas changé. Réessayez.',
  'Show Linear comments as replies': 'Montrer les commentaires de Linear comme réponses',
  'The destinations of this site did not change. Try again.':
    'Les destinations de ce site n’ont pas changé. Réessayez.',
  'Its notes stay in Fruitback, in this workspace.': 'Ses notes restent dans Fruitback, dans cet espace de travail.',
  Default: 'Par défaut',
  'Make it the default': 'Mettre par défaut',
  'Add a destination for {site}': 'Ajouter une destination pour {site}',
  'Add a destination…': 'Ajouter une destination…',
  // FRU-458: a team of Linear, then its projects, under the kind of their status.
  'Choose another team': 'Choisir une autre équipe',
  'Add a project of {team}': 'Ajouter un projet de {team}',
  'Search the projects of {team}': 'Chercher dans les projets de {team}',
  'Choose a project of {team}…': 'Choisir un projet de {team}…',
  'No project matches this search.': 'Aucun projet ne correspond à cette recherche.',
  'no project': 'aucun projet',
  '{count} project': '{count} projet',
  '{count} projects': '{count} projets',
  private: 'privée',
  Started: 'En cours',
  Planned: 'Planifiés',
  Backlog: 'Non planifiés',
  Paused: 'En pause',
  Completed: 'Terminés',
  Canceled: 'Annulés',
  'The whole team': 'Toute l’équipe',
  'No status': 'Sans statut',
  'A site sends to {count} places at most.': 'Un site envoie vers {count} destinations au plus.',
  'A note goes to the default place. With two places or more, a member chooses one in the widget when they write.':
    'Une note va vers la destination par défaut. À partir de deux destinations, un membre en choisit une dans le widget quand il écrit.',
  // The domains a workspace proves, for its previews (FRU-103).
  'This is not a domain. Type the name alone, like preview.acme.dev.':
    'Ce n’est pas un domaine. Tapez le nom seul, comme preview.acme.dev.',
  'A workspace holds 20 domains at most. Remove one first.':
    'Un espace de travail garde 20 domaines au plus. Retirez-en un d’abord.',
  'Only an owner or an admin of the workspace proves a domain.':
    'Seul un propriétaire ou un admin de l’espace de travail prouve un domaine.',
  'This domain is not proven, so it covers no preview yet.':
    'Ce domaine n’est pas prouvé : il ne couvre encore aucune preview.',
  'This domain was not added. Try again.': 'Ce domaine n’a pas été ajouté. Réessayez.',
  'The DNS was not checked. Try again.': 'Le DNS n’a pas été vérifié. Réessayez.',
  'The site of this domain did not change. Try again.': 'Le site de ce domaine n’a pas changé. Réessayez.',
  'The domain was not removed. Try again.': 'Le domaine n’a pas été retiré. Réessayez.',
  'Preview deploys': 'Previews',
  'Each preview has an address of its own. Prove that a domain is yours, and every address under it counts as a preview of the site you choose.':
    'Chaque preview a sa propre adresse. Prouvez qu’un domaine est à vous, et chaque adresse sous ce domaine compte comme une preview du site que vous choisissez.',
  Domain: 'Domaine',
  'Add the domain': 'Ajouter le domaine',
  'Your domains are safe.': 'Vos domaines ne sont pas perdus.',
  'No domain yet. A site covers its own address only.':
    'Aucun domaine pour l’instant. Un site ne couvre que sa propre adresse.',
  'The DNS did not confirm this domain for three days. Its previews are not covered until it does.':
    'Le DNS n’a pas confirmé ce domaine depuis trois jours. Ses previews ne sont plus couvertes tant qu’il ne le fait pas.',
  'The record is gone from the DNS since {when}. The previews of this domain are not covered until it is back.':
    'L’enregistrement a disparu du DNS depuis {when}. Les previews de ce domaine ne sont plus couvertes tant qu’il n’est pas revenu.',
  'Add this TXT record to the DNS of the domain, then check.':
    'Ajoutez cet enregistrement TXT au DNS du domaine, puis vérifiez.',
  Name: 'Nom',
  Value: 'Valeur',
  'Copy the value': 'Copier la valeur',
  'The browser refused the copy. Select the value above and copy it by hand.':
    'Le navigateur a refusé la copie. Sélectionnez la valeur ci-dessus et copiez-la à la main.',
  'Site whose previews are {pattern}': 'Site dont les previews sont {pattern}',
  'No site': 'Aucun site',
  'The DNS did not answer just now. Nothing changed: check again in a minute.':
    'Le DNS n’a pas répondu à l’instant. Rien n’a changé : vérifiez à nouveau dans une minute.',
  'Check the DNS': 'Vérifier le DNS',
  'The previews under {domain} are not covered any more. The record can stay in the DNS: adding the domain again proves it at once.':
    'Les previews sous {domain} ne sont plus couvertes. L’enregistrement peut rester dans le DNS : ajouter le domaine à nouveau le prouve aussitôt.',
  Proven: 'Prouvé',
  'Proof lost': 'Preuve perdue',
  'Not proven yet': 'Pas encore prouvé',
  // The sign-in page, and the tab that goes on by itself (FRU-235).
  'Sign in to Fruitback': 'Connectez-vous à Fruitback',
  'We email you a link that signs you in on this browser.':
    'Nous vous envoyons par e-mail un lien qui vous connecte dans ce navigateur.',
  'Email me a link': 'Recevoir un lien par e-mail',
  or: 'ou',
  'New to Fruitback?': 'Nouveau sur Fruitback ?',
  'Set up a workspace': 'Créer un espace de travail',
  'A sign-in link is on its way to {email}.': 'Un lien de connexion est en route vers {email}.',
  'Open it in this browser and this tab signs in by itself. The link works once, for fifteen minutes.':
    'Ouvrez-le dans ce navigateur, et cet onglet se connecte tout seul. Le lien fonctionne une fois, pendant quinze minutes.',
  'Send again in {time}': 'Renvoyer dans {time}',
  'Send again': 'Renvoyer',
  'Status of this note': 'Statut de cette note',
  'This status was removed from the site since the list was read. Reload the page.':
    'Ce statut a été retiré du site depuis la lecture de la liste. Rechargez la page.',
  'This status is hidden now, so no note goes in it. Choose another one.':
    'Ce statut est désormais masqué : aucune note n’y entre. Choisissez-en un autre.',
  'Only the person who left this note, or an owner or an admin, changes its status.':
    'Seule la personne qui a laissé cette note, ou un propriétaire ou un administrateur, change son statut.',
  'The status of this note changes in its tracker.': 'Le statut de cette note change dans son outil de suivi.',
  'This note is no longer in Fruitback. Reload the page.': 'Cette note n’est plus dans Fruitback. Rechargez la page.',
  'The status was not saved. Try again.': 'Le statut n’a pas été enregistré. Réessayez.',
  'You are signed in': 'Vous êtes connecté',
  'Your other Fruitback tab has carried on without you. You can close this one.':
    'Votre autre onglet Fruitback a continué sans vous. Vous pouvez fermer celui-ci.',
  'Continue in this tab': 'Continuer dans cet onglet',
  'A link works once, for fifteen minutes. This one was already used or ran out of time.':
    'Un lien fonctionne une fois, pendant quinze minutes. Celui-ci a déjà servi, ou son délai est passé.',
  'Send me a new link': 'M’envoyer un nouveau lien',
  // The setup on one screen (FRU-239).
  'Set up Fruitback': 'Mettre en place Fruitback',
  'Current step:': 'Étape en cours :',
  'Running your own server?': 'Vous hébergez votre propre serveur ?',
  'Self-hosting guide': 'Guide d’auto-hébergement',
  'Three steps to your first note on a live page.': 'Trois étapes jusqu’à votre première note sur une page en ligne.',
  'Three steps to your first note on a live page. Hosted in Europe.':
    'Trois étapes jusqu’à votre première note sur une page en ligne. Hébergé en Europe.',
  'Your account': 'Votre compte',
  'Your site': 'Votre site',
  'The address you review.': 'L’adresse que vous relisez.',
  'Three steps to your first note on {site}.': 'Trois étapes jusqu’à votre première note sur {site}.',
  'Three steps to your first note on {site}. Hosted in Europe.':
    'Trois étapes jusqu’à votre première note sur {site}. Hébergé en Europe.',
  'Added as soon as you are signed in.': 'Ajouté dès que vous êtes connecté.',
  'Put it on the site': 'Le mettre sur le site',
  'The extension, or a script tag.': 'L’extension, ou une balise de script.',
  'Preview of your site': 'Aperçu de votre site',
  'your site': 'votre site',
  'Your site shows here once you add it, with its pins.': 'Votre site s’affiche ici une fois ajouté, avec ses repères.',
  'A preview of your site. Pins show the same way on the real page.':
    'Un aperçu de votre site. Les repères s’affichent de la même façon sur la vraie page.',
  'We send you a sign-in link. No password to make up.':
    'Nous vous envoyons un lien de connexion. Aucun mot de passe à inventer.',
  'Your workspace takes the name of your domain. Rename it whenever you like.':
    'Votre espace de travail prend le nom de votre domaine. Renommez-le quand vous voulez.',
  'A sign-in link is on its way to {email}. Open it in this browser: this page carries on by itself.':
    'Un lien de connexion est en route vers {email}. Ouvrez-le dans ce navigateur : cette page continue toute seule.',
  'The link works once, for fifteen minutes. Nothing in it asks for a password.':
    'Le lien fonctionne une fois, pendant quinze minutes. Rien n’y demande un mot de passe.',
  'Signed in as {email}': 'Connecté en tant que {email}',
  'The workspace was not renamed. Try again.': 'L’espace de travail n’a pas été renommé. Réessayez.',
  'Only an owner or an admin of the workspace renames it.':
    'Seul un propriétaire ou un admin de l’espace de travail le renomme.',
  Save: 'Enregistrer',
  Rename: 'Renommer',
  'Any page of it will do.': 'N’importe laquelle de ses pages convient.',
  'Members of {workspace} see the notes': 'Les membres de {workspace} voient les notes',
  'Everyone who visits sees the notes': 'Tous les visiteurs voient les notes',
  'Your sites are safe.': 'Vos sites ne sont pas perdus.',
  Site: 'Site',
  Change: 'Modifier',
  '{site} is still in your sites, with its notes. Remove it in Sites if you no longer review it.':
    '{site} est toujours dans vos sites, avec ses notes. Retirez-le dans Sites si vous ne le relisez plus.',
  // The screen of an invitation (FRU-241).
  '{workspace} invited you': '{workspace} vous a invité',
  'Join {workspace} on Fruitback': 'Rejoignez {workspace} sur Fruitback',
  'You join as an admin: you manage the sites, the connectors and the members of {workspace}.':
    'Vous rejoignez en tant qu’admin : vous gérez les sites, les connecteurs et les membres de {workspace}.',
  'You join as a member: you see and leave notes on every site of {workspace}.':
    'Vous rejoignez en tant que membre : vous voyez et laissez des notes sur tous les sites de {workspace}.',
  'Signed in as': 'Connecté en tant que',
  'Not {email}?': 'Vous n’êtes pas {email} ?',
  'One more invitation': 'Une autre invitation',
  '{count} more invitations': '{count} autres invitations',
  'You are in': 'Vous y êtes',
  'One more thing: the extension shows the notes on the sites of {workspace} and lets you leave yours.':
    'Une dernière chose : l’extension affiche les notes sur les sites de {workspace} et vous permet de laisser les vôtres.',
  'One more thing: the extension shows the notes on {site} and lets you leave yours.':
    'Une dernière chose : l’extension affiche les notes sur {site} et vous permet de laisser les vôtres.',
  'Install the extension (beta)': 'Installer l’extension (bêta)',
  // The extension is already connected to the account (FRU-441).
  'Extension connected · {browser}': 'Extension connectée · {browser}',
  // The extension of this browser, connected in place by the console of the Cloud (FRU-487).
  'Extension connected in this browser': 'Extension connectée dans ce navigateur',
  'Approved. The extension finishes connecting within a minute, or press again to finish now.':
    'Approuvé. L’extension termine sa connexion dans la minute, ou appuyez de nouveau pour terminer maintenant.',
  'Your session ended. Sign in again, then connect this browser.':
    'Votre session a pris fin. Reconnectez-vous, puis connectez ce navigateur.',
  'Fruitback is installed in this browser. Connect it to your account here: no word to check.':
    'Fruitback est installé dans ce navigateur. Connectez-le à votre compte ici : aucun mot à vérifier.',
  'Connect another browser': 'Connecter un autre navigateur',
  'Your extension shows the notes on the sites of {workspace} and lets you leave yours.':
    'Votre extension affiche les notes sur les sites de {workspace} et vous permet de laisser les vôtres.',
  'Your extension shows the notes on {site} and lets you leave yours.':
    'Votre extension affiche les notes sur {site} et vous permet de laisser les vôtres.',
  'This browser is already connected': 'Ce navigateur est déjà connecté',
  'The extension is signed in with your account here. Click the Fruitback icon on a site to see its notes.':
    'L’extension est connectée à votre compte ici. Cliquez sur l’icône Fruitback sur un site pour voir ses notes.',
  'Open {site}': 'Ouvrir {site}',
  'Using Firefox?': 'Vous utilisez Firefox ?',
  'Install it in Firefox (beta)': 'L’installer dans Firefox (bêta)',
  // The last step of the setup (FRU-242), and the site itself in its preview (FRU-354).
  'Your site, as it is now. A blank frame or an error means your site refuses to show inside another page.':
    'Votre site, tel qu’il est. Un cadre vide ou une erreur signifie que votre site refuse de s’afficher dans une autre page.',
  'Show its address instead': 'Afficher son adresse à la place',
  '{site}, live': '{site}, en direct',
  'Many sites refuse to show inside another page: their X-Frame-Options or Content-Security-Policy header says so. Fruitback does not ask your site, so it cannot tell. Pins show on the page itself.':
    'Beaucoup de sites refusent de s’afficher dans une autre page : leur en-tête X-Frame-Options ou Content-Security-Policy le dit. Fruitback n’interroge pas votre site, il ne peut donc pas le savoir. Les repères s’affichent sur la page elle-même.',
  'Your site is on http and this console on https: a browser does not show an http page inside an https one. Pins show on the page itself.':
    'Votre site est en http et cette console en https : un navigateur n’affiche pas une page http dans une page https. Les repères s’affichent sur la page elle-même.',
  'This is the address of the console itself: it cannot show inside itself.':
    'C’est l’adresse de la console elle-même : elle ne peut pas s’afficher en elle-même.',
  'Open {site} in a new tab': 'Ouvrir {site} dans un nouvel onglet',
  'Show the live page': 'Afficher la page en direct',
  'Show an example': 'Voir un exemple',
  // The example page of before (FRU-242), on demand when the site cannot show (FRU-354).
  'An example page. Pins show the same way on your site.':
    'Une page d’exemple. Les repères s’affichent de la même façon sur votre site.',
  'Leave a note': 'Laisser une note',
  'Click Leave a note, then any part of the page.':
    'Cliquez sur Laisser une note, puis sur n’importe quelle partie de la page.',
  'Use one, or both.': 'Utilisez l’un, ou les deux.',
  'Browser extension': 'Extension de navigateur',
  "Nothing to deploy. Right for a client's site you cannot touch.":
    'Rien à déployer. Convient au site d’un client auquel vous ne pouvez pas toucher.',
  'Add it, then connect this browser: a page opens, and you click the Fruitback icon there.':
    'Ajoutez-la, puis connectez ce navigateur : une page s’ouvre, et vous y cliquez sur l’icône Fruitback.',
  // « Connect this browser », from the console (FRU-313).
  'The extension signs in with your account, in three steps.':
    'L’extension se connecte avec votre compte, en trois étapes.',
  'Click the Fruitback icon': 'Cliquez sur l’icône Fruitback',
  'in the toolbar. Not there? Open the puzzle piece at the right of the address bar.':
    'dans la barre d’outils. Absente ? Ouvrez la pièce de puzzle à droite de la barre d’adresse.',
  'Press Sign in with email': 'Appuyez sur Se connecter par e-mail',
  'in the popup. A tab of the console opens with a word.':
    'dans le popup. Un onglet de la console s’ouvre avec un mot.',
  'Check the word, then press Connect': 'Vérifiez le mot, puis appuyez sur Connecter',
  'in that tab. The popup shows the same word.': 'dans cet onglet. Le popup affiche le même mot.',
  'No extension in this browser yet?': 'Pas encore d’extension dans ce navigateur ?',
  'Script tag': 'Balise de script',
  'Before the closing body tag. Members see their pins on every visit.':
    'Avant la balise body fermante. Les membres voient leurs repères à chaque visite.',
  'Before the closing body tag. Every visitor sees the pins.':
    'Avant la balise body fermante. Chaque visiteur voit les repères.',
  'Copy script': 'Copier le script',
  'Open the site, click Leave a note, then any part of the page.':
    'Ouvrez le site, cliquez sur Laisser une note, puis sur n’importe quelle partie de la page.',
  'Open the console': 'Ouvrir la console',
  // The first note of the setup (FRU-242).
  'Waiting for your first note.': 'En attente de votre première note.',
  'Extension on': 'Extension activée',
  'Script on the site': 'Script sur le site',
  'Fruitback on the site': 'Fruitback sur le site',
  'First note received': 'Première note reçue',
  'just now': 'à l’instant',
  yesterday: 'hier',
  'on {day}': 'le {day}',
  'First note received {when}': 'Première note reçue {when}',
  'Your first note is in': 'Votre première note est arrivée',
  'It waits in the {workspace} workspace. Send your notes to a tracker or your own API whenever you like.':
    'Elle vous attend dans l’espace de travail {workspace}. Envoyez vos notes vers un outil de suivi ou votre propre API quand vous voulez.',
  // The setup with no question of access (FRU-610, board P6 of FRU-598).
  'Members of {workspace} see and leave notes. You can open it to every visitor later, in Sites.':
    'Les membres de {workspace} voient les notes et en laissent. Vous pourrez l’ouvrir à tous les visiteurs plus tard, dans Sites.',
  'Recommended for a members site': 'Recommandé pour un site réservé aux membres',
  'Recommended for a public site': 'Recommandé pour un site public',
  Hide: 'Masquer',
  'Install the extension': 'Installer l’extension',
  'Add it to your browser. The page that opens signs you in and turns on {site}.':
    'Ajoutez-la à votre navigateur. La page qui s’ouvre vous connecte et active {site}.',
  'On {page}': 'Sur {page}',
  'Connect Linear or GitHub': 'Connecter Linear ou GitHub',
  // How long ago (ago.ts).
  'Just now': 'À l’instant',
  '{count} min ago': 'il y a {count} min',
  '{count} h ago': 'il y a {count} h',
  Yesterday: 'Hier',
  '{count} days ago': 'il y a {count} jours',
  // The age of a row of the notes, short (FRU-685).
  '{count}m': '{count} min',
  '{count}h': '{count} h',
  '{count}d': '{count} j',
  '{count}w': '{count} sem.',
  // Sites, second time (FRU-270).
  'On the page with': 'Sur la page avec',
  'Last note': 'Dernière note',
  Statuses: 'Statuts',
  'None yet': 'Aucune pour l’instant',
  'Waiting for the first note': 'En attente de la première note',
  '1 not delivered yet': '1 pas encore livrée',
  '{count} not delivered yet': '{count} pas encore livrées',
  '1 note: {new} new, {todo} to do, {progress} in progress, {done} done, {closed} closed':
    '1 note : {new} nouvelle, {todo} à faire, {progress} en cours, {done} terminée, {closed} fermée',
  '{count} notes: {new} new, {todo} to do, {progress} in progress, {done} done, {closed} closed':
    '{count} notes : {new} nouvelles, {todo} à faire, {progress} en cours, {done} terminées, {closed} fermées',
  // Notes (FRU-245).
  'Where the notes went': 'Où sont parties les notes',
  All: 'Toutes',
  'In Fruitback': 'Dans Fruitback',
  'A connector that was removed': 'Un connecteur retiré',
  'A connector': 'Un connecteur',
  'Search notes': 'Chercher dans les notes',
  Status: 'Statut',
  'Any status': 'Tous les statuts',
  // FRU-667: every status but Done and Closed.
  Unresolved: 'Non résolues',
  // The board of the notes (FRU-436).
  'Show the notes as': 'Afficher les notes en',
  Table: 'Liste',
  Board: 'Tableau',
  'Notes by status': 'Notes par statut',
  'Notes in this column:': 'Notes dans cette colonne :',
  'No note here.': 'Aucune note ici.',
  Note: 'Note',
  'Left by': 'Laissée par',
  'Went to': 'Partie vers',
  When: 'Quand',
  Page: 'Page',
  'Show on the page': 'Voir sur la page',
  You: 'Vous',
  'Former member': 'Ancien membre',
  'Verified by {site}': 'Vérifié par {site}',
  Anonymous: 'Anonyme',
  Visitor: 'Visiteur',
  'Somebody of the workspace': 'Quelqu’un de l’espace de travail',
  'Not delivered yet': 'Pas encore livrée',
  'This note is no longer here.': 'Cette note n’est plus là.',
  'The note did not load': 'La note ne s’est pas chargée',
  Element: 'Élément',
  Component: 'Composant',
  File: 'Fichier',
  Screen: 'Écran',
  'No reply yet.': 'Aucune réponse pour l’instant.',
  'Edited the note': 'A modifié la note',
  'Withdrew the note': 'A retiré la note',
  'Moved the note': 'A déplacé la note',
  'Checked: looks fixed': 'Vérifié : semble corrigé',
  'Reopened: still wrong': 'Rouvert : toujours faux',
  'Anyone assigned': 'Toute personne assignée',
  'Assigned to me': 'Assignées à moi',
  'Assigned to nobody': 'Assignées à personne',
  'Any priority': 'Toute priorité',
  Label: 'Label',
  'Any label': 'Tout label',
  'Any due day': 'Toute échéance',
  Overdue: 'En retard',
  'Due this week': 'Pour cette semaine',
  // FRU-722: the views « New this week » and « Not delivered », and their filters.
  'New this week': 'Nouvelles cette semaine',
  'Not delivered': 'Non livrées',
  // FRU-723: the views of the person, saved from the bar of filters of the notes.
  'Save view': 'Enregistrer la vue',
  'Urgent bugs': 'Bugs urgents',
  'Only you see your views, in each browser where you sign in.':
    'Vous seul voyez vos vues, dans chaque navigateur où vous vous connectez.',
  'Rename the view': 'Renommer la vue',
  'Rename…': 'Renommer…',
  'Actions of the view {name}': 'Actions de la vue {name}',
  'Delete the view': 'Supprimer la vue',
  'The view « {name} » goes from your bar. Its notes stay where they are.':
    'La vue « {name} » quitte votre barre. Ses notes restent où elles sont.',
  'Delete « {name} »': 'Supprimer « {name} »',
  'The view was not deleted. Try again.': 'La vue n’a pas été supprimée. Réessayez.',
  'You keep 20 views already. Delete one, then save this one.':
    'Vous gardez déjà 20 vues. Supprimez-en une, puis enregistrez celle-ci.',
  'This view has a filter that you cannot keep.': 'Cette vue a un filtre que vous ne pouvez pas garder.',
  'Give the view a name of one line, 60 characters at most.':
    'Donnez à la vue un nom d’une ligne, de 60 caractères au plus.',
  'The view was not saved. Try again.': 'La vue n’a pas été enregistrée. Réessayez.',
  Left: 'Laissée',
  'This week': 'Cette semaine',
  'Any time': 'N’importe quand',
  Delivery: 'Livraison',
  'Any delivery': 'Toute livraison',
  Archived: 'Archivées',
  'Move up': 'Monter',
  'Move down': 'Descendre',
  'Bring back': 'Désarchiver',
  Archive: 'Archiver',
  'Delete…': 'Supprimer…',
  'Delete this note': 'Supprimer cette note',
  'The note, its replies and its labels go for good. Nobody can bring them back.':
    'La note, ses réponses et ses labels partent pour de bon. Personne ne pourra les récupérer.',
  'New label…': 'Nouveau label…',
  'New label': 'Nouveau label',
  'Add the label': 'Ajouter le label',
  'No label yet': 'Aucun label pour l’instant',
  'An owner or an admin adds them.': 'Un propriétaire ou un admin les ajoute.',
  Assignee: 'Personne assignée',
  Nobody: 'Personne',
  Priority: 'Priorité',
  'No priority': 'Aucune priorité',
  'Due day': 'Échéance',
  Tomorrow: 'Demain',
  'In a week': 'Dans une semaine',
  'No due day': 'Aucune échéance',
  Labels: 'Labels',
  'Actions of this note': 'Actions de cette note',
  'Only the person who left this note, or an owner or an admin, changes it.':
    'Seule la personne qui a laissé cette note, ou un propriétaire ou un admin, peut la modifier.',
  'This label was removed since the list was read. Reload the page.':
    'Ce label a été supprimé depuis la lecture de la liste. Rechargez la page.',
  'This note changes in its tracker.': 'Cette note se modifie dans son outil de suivi.',
  'This server keeps no task: nothing of a note changes here.':
    'Ce serveur ne garde pas de tâches : rien d’une note ne se modifie ici.',
  'The change was not saved. Try again.': 'La modification n’a pas été enregistrée. Réessayez.',
  'The workspace has a label of this name.': 'L’espace de travail a déjà un label de ce nom.',
  'The label is added to the workspace, but not to this note: {why}':
    'Le label est ajouté à l’espace de travail, mais pas à cette note : {why}',
  'The label was not saved. Try again.': 'Le label n’a pas été enregistré. Réessayez.',
  // FRU-656: several tasks at once.
  'Select: {note}': 'Sélectionner : {note}',
  'Select every task of this page': 'Sélectionner toutes les tâches de cette page',
  // The list of the notes, a line per note (FRU-685).
  'Select every task of {status}': 'Sélectionner toutes les tâches de {status}',
  Fruitback: 'Fruitback',
  Failed: 'Échec',
  Actions: 'Actions',
  // The head and the bar of the notes (FRU-686).
  Me: 'Moi',
  Filter: 'Filtrer',
  'Filters on': 'Filtres actifs',
  'Remove the filter {field}: {value}': 'Retirer le filtre {field} : {value}',
  Clear: 'Effacer',
  Display: 'Affichage',
  // The panel of a note, beside the list (FRU-687).
  'Open in {place}': 'Ouvrir dans {place}',
  'the tracker': 'l’outil de suivi',
  'Previous note': 'Note précédente',
  'Next note': 'Note suivante',
  'More of this note': 'Plus sur cette note',
  'Sent to': 'Envoyée à',
  'Open on the page': 'Ouvrir sur la page',
  'No capture of this page.': 'Aucune capture de cette page.',
  'The page when the note was left': 'La page quand la note a été laissée',
  Activity: 'Activité',
  'Synced with {place}': 'Synchronisée avec {place}',
  'Technical details': 'Détails techniques',
  '1 note selected': '1 note sélectionnée',
  '{count} notes selected': '{count} notes sélectionnées',
  'Select the {count} of this page': 'Sélectionner les {count} de cette page',
  'The selected notes': 'Les notes sélectionnées',
  'Clear the selection': 'Vider la sélection',
  'Actions of the {count} selected notes': 'Actions des {count} notes sélectionnées',
  'Delete {count} notes': 'Supprimer {count} notes',
  'The {count} notes, their replies and their labels go for good. Nobody can bring them back.':
    'Les {count} notes, leurs réponses et leurs labels partent pour de bon. Personne ne pourra les récupérer.',
  'Keep them': 'Les garder',
  '1 note changed.': '1 note modifiée.',
  '{count} notes changed.': '{count} notes modifiées.',
  '1 note deleted.': '1 note supprimée.',
  '{count} notes deleted.': '{count} notes supprimées.',
  'None of these notes is yours to change: only the person who left a note, or an owner or an admin, changes it.':
    'Aucune de ces notes ne peut être modifiée par vous : seule la personne qui a laissé une note, ou un propriétaire ou un admin, peut la modifier.',
  '1 of them is not yours to change: it stays as it is.':
    '1 d’entre elles ne peut pas être modifiée par vous : elle reste telle quelle.',
  '{count} of them are not yours to change: they stay as they are.':
    '{count} d’entre elles ne peuvent pas être modifiées par vous : elles restent telles quelles.',
  'One of these notes is not yours to change. Nothing changed.':
    'L’une de ces notes ne peut pas être modifiée par vous. Rien n’a changé.',
  'One of these notes would hold more than 20 labels. Nothing changed.':
    'L’une de ces notes aurait plus de 20 labels. Rien n’a changé.',
  'One of these notes changes in its tracker. Nothing changed.':
    'L’une de ces notes se modifie dans son outil de suivi. Rien n’a changé.',
  'This status is not one of the site of every note any more. Reload the page.':
    'Ce statut n’est plus un statut du site de chaque note. Rechargez la page.',
  'One of these notes is no longer in Fruitback. Reload the page.':
    'L’une de ces notes n’est plus dans Fruitback. Rechargez la page.',
  'Nothing was saved. Try again.': 'Rien n’a été enregistré. Réessayez.',
  'The label is added to the workspace, but not to these notes: {why}':
    'Le label est ajouté à l’espace de travail, mais pas à ces notes : {why}',

  'Give the label a name of 40 characters at most.': 'Donnez au label un nom de 40 caractères au plus.',
  Red: 'Rouge',
  Orange: 'Orange',
  Yellow: 'Jaune',
  Green: 'Vert',
  Teal: 'Bleu-vert',
  Blue: 'Bleu',
  Purple: 'Violet',
  Grey: 'Gris',
  Low: 'Basse',
  Medium: 'Moyenne',
  High: 'Haute',
  Urgent: 'Urgente',
  'Due {day}': 'Échéance {day}',
  'Assigned to {name}': 'Assignée à {name}',
  'a member': 'un membre',
  'Not delivered: Fruitback stopped trying': 'Non livrée : Fruitback a cessé d’essayer',
  'Pages of notes': 'Pages de notes',
  'Search sites': 'Chercher un site',
  'Search by address': 'Chercher par adresse',
  'No site matches « {search} ».': 'Aucun site ne correspond à « {search} ».',
  'Clear the search': 'Effacer la recherche',
  'Pages of sites': 'Pages de sites',
  'GitHub did not send the repositories of this installation. Try again in a moment.':
    'GitHub n’a pas envoyé les dépôts de cette installation. Réessayez dans un instant.',
  'Each site chooses where its notes go, on the Sites screen.':
    'Chaque site choisit où vont ses notes, dans l’écran Sites.',
  'Open the sites': 'Ouvrir les sites',
  'GitHub, private repositories of {account}': 'GitHub, dépôts privés de {account}',
  'GitHub, public repositories of {account}: their issues are public':
    'GitHub, dépôts publics de {account} : leurs tickets sont publics',
  // FRU-500: a repository past the 1,000 that GitHub lists.
  'GitHub lists {listed} of the {total} repositories of {account}. Add another one by its name.':
    'GitHub liste {listed} des {total} dépôts de {account}. Ajoutez-en un autre par son nom.',
  'Repository of {account}': 'Dépôt de {account}',
  Add: 'Ajouter',
  'The App reaches no repository {name}.': 'L’application n’atteint aucun dépôt {name}.',
  'The GitHub App is no longer installed on {account}. Disconnect it on the Connectors screen, then connect GitHub again.':
    'L’application GitHub n’est plus installée sur {account}. Déconnectez-la dans l’écran Connecteurs, puis connectez GitHub de nouveau.',
  'Write the repository as owner/name.': 'Écrivez le dépôt sous la forme propriétaire/nom.',
  'GitHub did not answer. Try again in a moment.': 'GitHub n’a pas répondu. Réessayez dans un instant.',
  'Where the notes of {site} go': 'Où vont les notes de {site}',
  'Where the notes go': 'Où vont les notes',
  'The tracker refuses a place of this site, and its notes do not leave. Open the site to change it.':
    'L’outil de suivi refuse un endroit de ce site, et ses notes ne partent plus. Ouvrez le site pour le changer.',
  'Since {when}, the tracker refuses this place, and the notes of this site do not leave: the team or the project is gone, or the project moved to another team. Add the right place, make it the default, then remove this one.':
    'Depuis {when}, l’outil de suivi refuse cet endroit, et les notes de ce site ne partent plus : l’équipe ou le projet n’existe plus, ou le projet a changé d’équipe. Ajoutez le bon endroit, faites-en l’endroit par défaut, puis retirez celui-ci.',
  'Destinations of {site}': 'Destinations de {site}',
  // FRU-743: the panel « Settings » of a place, in the words of `design/destination-settings/`.
  'Default settings': 'Réglages par défaut',
  '1 setting': '1 réglage',
  '{count} settings': '{count} réglages',
  'Settings of {place}': 'Réglages de {place}',
  'Action required': 'Action requise',
  // FRU-750: the section « Capture » of the panel, in the words of `design/destination-settings/`.
  Capture: 'Capture',
  'Join a capture by default': 'Joindre une capture par défaut',
  'The person can still remove it, or add a file.': 'La personne peut toujours la retirer, ou ajouter un fichier.',
  'What it shows': 'Ce qu’elle montre',
  'The element': 'L’élément',
  'The visible window': 'La fenêtre visible',
  'In the composer of the extension. The widget of a site joins one only when the site takes it.':
    'Dans le composer de l’extension. Le widget d’un site n’en joint une que si le site la prend.',
  'GitHub takes no file: no capture is sent there.': 'GitHub ne prend aucun fichier : aucune capture n’y part.',
  // FRU-751: the row « Fruitback » of a site with no destination, and its panel « Settings ».
  'The settings did not load.': 'Les réglages n’ont pas été lus.',
  'Where the notes of {site} stay': 'Où restent les notes de {site}',
  'Read again the settings of Fruitback': 'Relire les réglages de Fruitback',
  'Read again': 'Relire',
  'The notes of this site stay in Fruitback, as tasks of this workspace.':
    'Les notes de ce site restent dans Fruitback, comme tâches de cet espace.',
  'The status was removed from the site, or hidden: new notes arrive in New.':
    'Le statut a été retiré du site, ou masqué : les nouvelles notes arrivent dans Nouveau.',
  'The person left the workspace: new tasks arrive with nobody.':
    'La personne a quitté l’espace : les nouvelles tâches arrivent sans assigné.',
  'A label was removed: new tasks arrive without it.':
    'Un label a été supprimé : les nouvelles tâches arrivent sans lui.',
  'This status was removed from the site. Choose another, then save.':
    'Ce statut a été retiré du site. Choisissez-en un autre, puis enregistrez.',
  'This status is hidden on the site. Choose another, then save.':
    'Ce statut est masqué sur le site. Choisissez-en un autre, puis enregistrez.',
  'This person is no longer a member of the workspace. Choose another, then save.':
    'Cette personne n’est plus membre de l’espace. Choisissez-en une autre, puis enregistrez.',
  'A label was removed since the list was read. Close the panel, then open it again.':
    'Un label a été supprimé depuis la lecture de la liste. Fermez le panneau, puis rouvrez-le.',
  'This server keeps no task: a note of this site has nowhere to go.':
    'Ce serveur ne garde aucune tâche : une note de ce site n’a nulle part où aller.',
  'The statuses, the members or the labels did not load. The settings stay as they are.':
    'Les statuts, les membres ou les labels n’ont pas été lus. Les réglages restent tels quels.',
  'When a task arrives': 'Quand une tâche arrive',
  'A label that was removed is taken off the defaults when you save.':
    'Un label supprimé est retiré des réglages quand vous enregistrez.',
  'New, the default': 'Nouveau, par défaut',
  'A status removed from the site': 'Un statut retiré du site',
  'A person who left the workspace': 'Une personne qui a quitté l’espace',
  'A change applies to the notes that come after it. The tasks already kept do not change.':
    'Un changement vaut pour les notes qui viennent après. Les tâches déjà gardées ne changent pas.',
  'Shared by every site that sends to {place}. A site that wants other settings sends to another team or project.':
    'Partagés par tous les sites qui envoient à {place}. Un site qui veut d’autres réglages envoie à une autre équipe ou un autre projet.',
  'A change applies to the notes that come after it. The issues already sent do not change.':
    'Un changement vaut pour les notes qui viennent après. Les tickets déjà envoyés ne changent pas.',
  Replies: 'Réponses',
  'For every place of this connector.': 'Pour tous les lieux de ce connecteur.',
  'These settings did not change. Try again.': 'Ces réglages n’ont pas changé. Réessayez.',
  '{tool} refused {setting}': '{tool} a refusé {setting}',
  'Since {when}, one issue arrived without it. Change it, then save.':
    'Depuis le {when}, un ticket est arrivé sans ce réglage. Changez-le, puis enregistrez.',
  'Since {when}, {count} issues arrived without it. Change it, then save.':
    'Depuis le {when}, {count} tickets sont arrivés sans ce réglage. Changez-le, puis enregistrez.',
  'the status of arrival': 'le statut d’arrivée',
  'the assignee': 'l’assigné',
  'the labels': 'les labels',
  'the priority': 'la priorité',
  'the milestone': 'le jalon',
  // FRU-745: the status of arrival of a Linear place.
  'When an issue arrives': 'Quand un ticket arrive',
  'Status of arrival': 'Statut d’arrivée',
  'The default of {tool}': 'L’état par défaut de {tool}',
  'A status removed from the team': 'Un statut retiré de l’équipe',
  'A status of another stage moves the note at once: a note that arrives in « Todo » is « To do », and leaves the new notes.':
    'Un statut d’une autre étape déplace la note tout de suite : une note qui arrive dans « Todo » est « À faire », et quitte les nouvelles notes.',
  'The statuses of {tool} did not load. The status of arrival stays as it is.':
    'Les statuts de {tool} ne se sont pas chargés. Le statut d’arrivée reste tel quel.',
  'This status is no longer in the team. Choose another, then save.':
    'Ce statut n’est plus dans l’équipe. Choisissez-en un autre, puis enregistrez.',
  // FRU-746: the status of arrival of Jira and ClickUp, the section of arrival of Asana, and frame C.
  'Section of arrival': 'Section d’arrivée',
  'the section of arrival': 'la section d’arrivée',
  'A status removed from the project': 'Un statut retiré du projet',
  'A status removed from the list': 'Un statut retiré de la liste',
  'A section removed from the project': 'Une section retirée du projet',
  'This status is no longer in the project. Choose another, then save.':
    'Ce statut n’est plus dans le projet. Choisissez-en un autre, puis enregistrez.',
  'This status is no longer in the list. Choose another, then save.':
    'Ce statut n’est plus dans la liste. Choisissez-en un autre, puis enregistrez.',
  'This section is no longer in the project. Choose another, then save.':
    'Cette section n’est plus dans le projet. Choisissez-en une autre, puis enregistrez.',
  'The sections of {tool} did not load. The section of arrival stays as it is.':
    'Les sections de {tool} ne se sont pas chargées. La section d’arrivée reste telle quelle.',
  'Jira opens an issue in the first status of its workflow, then moves it to this one. A status that no transition leads to leaves it where it opens.':
    'Jira ouvre un ticket dans le premier statut de son workflow, puis le déplace dans celui-ci. Un statut qu’aucune transition n’atteint le laisse où il s’ouvre.',
  '{tool} has no status to arrive in: an issue opens. The stage follows its state.':
    '{tool} n’a pas de statut d’arrivée : un ticket s’ouvre. L’étape suit son état.',
  // FRU-749: the labels, the priority and the milestone of a place, in the words of frame B.
  'A label is no longer in the tool. Choose the labels again, then save.':
    'Un label n’est plus dans l’outil. Choisissez à nouveau les labels, puis enregistrez.',
  'This priority is no longer in the tool. Choose another, then save.':
    'Cette priorité n’est plus dans l’outil. Choisissez-en une autre, puis enregistrez.',
  'This milestone is no longer open. Choose another, then save.':
    'Ce jalon n’est plus ouvert. Choisissez-en un autre, puis enregistrez.',
  'The labels and the lists of {tool} did not load. These settings stay as they are.':
    'Les labels et les listes de {tool} ne se sont pas chargés. Ces réglages restent tels quels.',
  '{tool} has no tag to offer.': '{tool} n’a aucun tag à proposer.',
  '{tool} has no label to offer.': '{tool} n’a aucun label à proposer.',
  Tags: 'Tags',
  'A label removed from the tool': 'Un label retiré de l’outil',
  'A tag removed from the tool': 'Un tag retiré de l’outil',
  'the tags': 'les tags',
  'Fruitback’s own tags stay beside them. {count} at most.': 'Les tags de Fruitback restent à côté. {count} au plus.',
  'Fruitback’s own labels stay beside them. {count} at most.':
    'Les labels de Fruitback restent à côté. {count} au plus.',
  'A priority removed from the tool': 'Une priorité retirée de l’outil',
  'No milestone': 'Aucun jalon',
  Milestone: 'Jalon',
  'A milestone no longer open': 'Un jalon qui n’est plus ouvert',
  // FRU-747: the assignee of a place.
  'The people of {tool} did not load. The assignee stays as it is.':
    'Les personnes de {tool} ne se sont pas chargées. L’assigné reste tel quel.',
  'A person no longer in {tool}': 'Une personne qui n’est plus dans {tool}',
  'This person can no longer be assigned here. Choose another, then save.':
    'Cette personne ne peut plus être assignée ici. Choisissez-en une autre, puis enregistrez.',
  // FRU-744: the template and the details of a place, in the words of `design/destination-settings/`.
  'The selector and the tag': 'Le sélecteur et la balise',
  'The component and its file, when the build gives them': 'Le composant et son fichier, quand le build les donne',
  Viewport: 'Fenêtre',
  'The size of the window': 'La taille de la fenêtre',
  'Only when the site sends it (includeEnv)': 'Seulement quand le site l’envoie (includeEnv)',
  'Reported by': 'Signalé par',
  'Who wrote the note': 'Qui a écrit la note',
  '« {variable} » is not a variable.': '« {variable} » n’est pas une variable.',
  'A line cannot open a block of code: the block of the note comes after.':
    'Une ligne ne peut pas ouvrir un bloc de code : le bloc de la note vient après.',
  'Title and description': 'Titre et description',
  Description: 'Description',
  'Variables: {variables}. An empty variable writes nothing, and a line left empty goes. Empty fields: the issue of today.':
    'Variables : {variables}. Une variable vide n’écrit rien, et une ligne restée vide disparaît. Champs vides : le ticket d’aujourd’hui.',
  'Preview, with a note of example': 'Aperçu, avec une note d’exemple',
  'Then the block of the note, always: Fruitback reads the note back from it.':
    'Puis le bloc de la note, toujours : Fruitback y relit la note.',
  Details: 'Détails',
  'Technical details in the description': 'Détails techniques dans la description',
  'An unticked box removes its line from the text your team reads. The block of the note keeps every field.':
    'Une case décochée retire sa ligne du texte que lit votre équipe. Le bloc de la note garde tous les champs.',
  'With a template, an unticked box empties its variable. The block of the note keeps every field.':
    'Avec un modèle, une case décochée vide sa variable. Le bloc de la note garde tous les champs.',
  'Add a destination': 'Ajouter une destination',
  '(opens in a new tab)': '(s’ouvre dans un nouvel onglet)',
  'The connectors of this workspace did not load.': 'Les connecteurs de cet espace de travail ne se sont pas chargés.',
  'No connector is added.': 'Aucun connecteur n’est ajouté.',
  '{source} did not send its places. Try again in a moment.':
    '{source} n’a pas envoyé ses destinations. Réessayez dans un instant.',
  'Some connectors did not send their places. Try again in a moment.':
    'Des connecteurs n’ont pas envoyé leurs destinations. Réessayez dans un instant.',
  '{from} to {to} of {total}': '{from} à {to} sur {total}',
  'Previous page': 'Page précédente',
  'First page': 'Première page',
  'Next page': 'Page suivante',
  'Page {page}': 'Page {page}',
  'The notes did not load': 'Les notes ne se sont pas chargées',
  // FRU-724: the end of the list of the notes, read as it scrolls.
  'Load more': 'Charger la suite',
  '{shown} of {total}': '{shown} sur {total}',
  'The next notes did not load.': 'Les notes suivantes ne se sont pas chargées.',
  '1 more note. {shown} of {total} shown.': '1 note de plus. {shown} sur {total} affichées.',
  '{count} more notes. {shown} of {total} shown.': '{count} notes de plus. {shown} sur {total} affichées.',
  'The first {count} notes are shown. A filter or the search finds the others.':
    'Les {count} premières notes sont affichées. Un filtre ou la recherche trouve les autres.',
  'The members did not load': 'Les membres ne se sont pas chargés',
  'The members did not load.': 'Les membres ne se sont pas chargés.',
  'The labels did not load.': 'Les labels ne se sont pas chargés.',
  'Your members are safe.': 'Vos membres ne sont pas perdus.',
  'Your notes are safe.': 'Vos notes ne sont pas perdues.',
  'No note yet. Notes show here as soon as someone leaves one on a site of {workspace}.':
    'Pas encore de note. Les notes s’affichent ici dès que quelqu’un en laisse une sur un site de {workspace}.',
  'No note matches.': 'Aucune note ne correspond.',
  'Clear the filters': 'Effacer les filtres',
  // Connect this browser (FRU-240).
  'This browser is not connected': 'Ce navigateur n’est pas connecté',
  'The extension stays signed out. To connect it later, open its popup and sign in from there.':
    'L’extension reste déconnectée. Pour la connecter plus tard, ouvrez sa fenêtre et connectez-vous depuis celle-ci.',
  'This request no longer works': 'Cette demande ne fonctionne plus',
  'A request works for fifteen minutes, and is answered once. Open the popup again, and sign in from there.':
    'Une demande fonctionne quinze minutes, et reçoit une seule réponse. Rouvrez la fenêtre de l’extension, et connectez-vous depuis celle-ci.',
  'The Fruitback extension asks to sign in as you. It reads and leaves notes on the sites of your workspaces, and nothing else.':
    'L’extension Fruitback demande à se connecter en votre nom. Elle lit et laisse des notes sur les sites de vos espaces de travail, et rien d’autre.',
  'Check that the popup shows the same word': 'Vérifiez que la fenêtre de l’extension affiche le même mot',
  Account: 'Compte',
  Browser: 'Navigateur',
  Workspaces: 'Espaces de travail',
  // Workspace settings, FRU-414.
  'Workspace settings': 'Réglages de l’espace de travail',
  'Settings that every member of {name} sees.': 'Les réglages que voit chaque membre de {name}.',
  'The name is saved.': 'Le nom est enregistré.',
  'The address is saved.': 'L’adresse est enregistrée.',
  'The name and the address are saved.': 'Le nom et l’adresse sont enregistrés.',
  'Use 3 to 40 lowercase letters, digits or hyphens, with a letter or a digit at each end.':
    'Utilisez de 3 à 40 lettres minuscules, chiffres ou tirets, avec une lettre ou un chiffre à chaque bout.',
  'This address is reserved for Fruitback. Choose another one.':
    'Cette adresse est réservée à Fruitback. Choisissez-en une autre.',
  'Another workspace already has this address. Choose another one.':
    'Un autre espace de travail a déjà cette adresse. Choisissez-en une autre.',
  // Settings › Appearance, FRU-694.
  'Only for you, on this account. Every member picks their own.':
    'Pour vous seul, sur ce compte. Chaque membre choisit la sienne.',
  Theme: 'Thème',
  'Slate (default)': 'Ardoise (par défaut)',
  Snow: 'Neige',
  Zinc: 'Zinc',
  Midnight: 'Minuit',
  Graphite: 'Graphite',
  Customize: 'Personnaliser',
  'Reset the appearance': 'Rétablir l’apparence',
  Mode: 'Mode',
  'Follow the system, or pick one': 'Suivre le système, ou en choisir un',
  Light: 'Clair',
  Dark: 'Sombre',
  System: 'Système',
  Sidebar: 'Barre latérale',
  'Tint of the sidebar against the page': 'Teinte de la barre latérale par rapport à la page',
  Faint: 'Légère',
  'The theme’s': 'Celle du thème',
  Deep: 'Soutenue',
  Ink: 'Encre',
  Accent: 'Accent',
  'Buttons, focus ring and the unread dot': 'Boutons, anneau de focus et pastille non lue',
  'Fruitback red': 'Rouge Fruitback',
  Indigo: 'Indigo',
  Density: 'Densité',
  'Row height in lists and tables': 'Hauteur des lignes des listes et des tableaux',
  Compact: 'Compacte',
  Comfortable: 'Confortable',
  '{height} px rows': 'Lignes de {height} px',
  'Corner radius': 'Arrondi des coins',
  'Same on every button, field and menu': 'Le même pour chaque bouton, champ et menu',
  'Font size': 'Taille du texte',
  'Base size of the console': 'Taille de base de la console',
  'This browser does not keep your choice: it shows in this tab only, until you close it.':
    'Ce navigateur ne garde pas votre choix : il s’affiche dans cet onglet seulement, jusqu’à sa fermeture.',
  'Your account did not keep this choice: other browsers do not show it. Choose again to retry.':
    'Votre compte n’a pas gardé ce choix : les autres navigateurs ne l’affichent pas. Choisissez de nouveau pour réessayer.',
  // The page « General » of the settings, FRU-693.
  'Every member of {name} sees these.': 'Chaque membre de {name} les voit.',
  Identity: 'Identité',
  'Workspace URL': 'Adresse de l’espace de travail',
  'Danger zone': 'Zone de danger',
  'Delete {workspace}?': 'Supprimer {workspace} ?',
  'Its sites, its members and the positions of its pins go, for every member, and cannot come back. Items already in your trackers stay there.':
    'Ses sites, ses membres et la position de ses repères disparaissent pour chaque membre, sans retour possible. Les éléments déjà dans vos outils de suivi y restent.',
  'Deleting…': 'Suppression…',
  Upload: 'Envoyer',
  Replace: 'Remplacer',
  // The pages of the settings, FRU-544.
  General: 'Général',
  AI: 'IA',
  // The logo of a workspace, FRU-428.
  Logo: 'Logo',
  'Upload a logo': 'Envoyer un logo',
  'Replace the logo': 'Remplacer le logo',
  'Remove the logo': 'Retirer le logo',
  'Uploading…': 'Envoi…',
  'Removing…': 'Retrait…',
  'The logo is saved.': 'Le logo est enregistré.',
  'The logo is removed.': 'Le logo est retiré.',
  'PNG, JPEG or WebP, up to 512 KB. Shown beside the workspace name.':
    'PNG, JPEG ou WebP, 512 Ko au plus. Affiché à côté du nom de l’espace de travail.',
  'Only an owner or an admin of the workspace changes its logo.':
    'Seul un propriétaire ou un admin de l’espace de travail change son logo.',
  'Choose a PNG, JPEG or WebP image. SVG is not accepted.':
    'Choisissez une image PNG, JPEG ou WebP. Le SVG n’est pas accepté.',
  'The image is over 512 KB. Choose a smaller one.': 'L’image dépasse 512 Ko. Choisissez-en une plus légère.',
  'This file is not the image its type says. Choose another one.':
    'Ce fichier n’est pas l’image que son type annonce. Choisissez-en un autre.',
  'The image is over 4096 pixels on a side. Choose a smaller one.':
    'L’image dépasse 4096 pixels de côté. Choisissez-en une plus petite.',
  'This file is empty. Choose another one.': 'Ce fichier est vide. Choisissez-en un autre.',
  'The logo was not saved. Try again.': 'Le logo n’a pas été enregistré. Réessayez.',
  'The logo was not removed. Try again.': 'Le logo n’a pas été retiré. Réessayez.',
  'Saving…': 'Enregistrement…',
  'No workspace yet': 'Aucun pour l’instant',
  'Connecting…': 'Connexion…',
  'Connect {browser}': 'Connecter {browser}',
  'Not now': 'Pas maintenant',
  'You can disconnect it at any time from My account.': 'Vous pouvez le déconnecter à tout moment depuis Mon compte.',
  '{browser} is connected': '{browser} est connecté',
  'It reads the sites of your workspaces, and you have none yet. Set one up, and the popup finds its site.':
    'Elle lit les sites de vos espaces de travail, et vous n’en avez encore aucun. Créez-en un, et la fenêtre de l’extension trouvera son site.',
  'Open the popup on any site of {workspaces}. You can close this tab.':
    'Ouvrez la fenêtre de l’extension sur n’importe quel site de {workspaces}. Vous pouvez fermer cet onglet.',
  'Sign in to connect this browser': 'Connectez-vous pour connecter ce navigateur',
  'The Fruitback extension is waiting. Sign in, then check the word and connect it.':
    'L’extension Fruitback attend. Connectez-vous, puis vérifiez le mot et connectez-la.',
  'The Fruitback extension in {browser} is waiting. Sign in, then check the word and connect it.':
    'L’extension Fruitback de {browser} attend. Connectez-vous, puis vérifiez le mot et connectez-la.',
  'Open it in this browser: this page comes back to the word to check. The link works once, for fifteen minutes.':
    'Ouvrez-le dans ce navigateur : cette page revient au mot à vérifier. Le lien fonctionne une fois, pendant quinze minutes.',
  // Members, « Last seen » (FRU-247, FRU-249).
  Today: 'Aujourd’hui',
  'Not seen yet': 'Pas encore vu',
  // My account, FRU-249.
  Linked: 'Lié',
  'Not linked': 'Non lié',
  // FRU-416: the provider and the address of the account, then what to do.
  'Your {provider} account does not have the address {email}. Fruitback links only a {provider} account that has the address of your account. In {provider}, choose the account {email}, or keep signing in as you do now.':
    'Votre compte {provider} n’a pas l’adresse {email}. Fruitback ne lie qu’un compte {provider} qui a l’adresse de votre compte. Dans {provider}, choisissez le compte {email}, ou continuez de vous connecter comme aujourd’hui.',
  'This {provider} account already opens another Fruitback account. To link it here, that account must unlink it first, or an administrator of this instance must delete that account.':
    'Ce compte {provider} ouvre déjà un autre compte Fruitback. Pour le lier ici, l’autre compte doit d’abord le délier, ou être supprimé par un administrateur de l’instance.',
  '{provider} did not say that its address is verified. Verify it at {provider}, then link again.':
    '{provider} n’a pas dit que son adresse est vérifiée. Vérifiez-la chez {provider}, puis liez à nouveau.',
  'Your session ended before {provider} was linked. Sign in, then link again.':
    'Votre session a pris fin avant que {provider} soit lié. Connectez-vous, puis liez à nouveau.',
  '{provider} was not linked.': '{provider} n’a pas été lié.',
  '{provider} was not linked. If {provider} has not verified the address of that account, verify it there. Then link again.':
    '{provider} n’a pas été lié. Si {provider} n’a pas vérifié l’adresse de ce compte, vérifiez-la chez lui. Puis liez à nouveau.',
  '{provider} was not linked. Try again.': '{provider} n’a pas été lié. Réessayez.',
  'The account was not linked.': 'Le compte n’a pas été lié.',
  'This is the last way you sign in here: link another one first.':
    'C’est votre dernière façon de vous connecter ici : liez-en une autre d’abord.',
  'Sign in again first: a way to sign in changes only in the day after a sign-in.':
    'Reconnectez-vous d’abord : une façon de se connecter ne change que dans la journée qui suit une connexion.',
  '{provider} is still linked. Try again.': '{provider} est toujours lié. Réessayez.',
  'A name is one line of 1 to 80 characters.': 'Un nom tient sur une ligne, de 1 à 80 caractères.',
  'Your name was not changed. Try again.': 'Votre nom n’a pas été changé. Réessayez.',
  '{provider} is linked to your account.': '{provider} est lié à votre compte.',
  'Not sent by this Fruitback': 'Pas envoyé par ce Fruitback',
  Unlink: 'Délier',
  Link: 'Lier',
  'Unlink {provider}': 'Délier {provider}',
  'You no longer sign in with {provider}. Your account and its notes stay.':
    'Vous ne vous connectez plus avec {provider}. Votre compte et ses notes restent.',
  'Link {provider}': 'Lier {provider}',
  // FRU-415: a provider of another address, confirmed on the way back.
  '{provider} gave no address for that account. Fruitback links only an account whose address {provider} verified. Add one at {provider}, then link again.':
    '{provider} n’a donné aucune adresse pour ce compte. Fruitback ne lie qu’un compte dont {provider} a vérifié l’adresse. Ajoutez-en une chez {provider}, puis liez à nouveau.',
  'The address of this {provider} account is the one of another Fruitback account. Fruitback never joins two accounts: link it from that account, or choose another {provider} account.':
    'L’adresse de ce compte {provider} est celle d’un autre compte Fruitback. Fruitback ne réunit jamais deux comptes : liez-le depuis cet autre compte, ou choisissez un autre compte {provider}.',
  'A {provider} account is already linked here. Unlink it first, then link the other one.':
    'Un compte {provider} est déjà lié ici. Déliez-le d’abord, puis liez l’autre.',
  'The link of {provider} waited too long, or was answered in another tab. Link {provider} again.':
    'La liaison de {provider} a trop attendu, ou a reçu une réponse dans un autre onglet. Liez {provider} à nouveau.',
  'Link the {provider} account {email} to your Fruitback account?':
    'Lier le compte {provider} {email} à votre compte Fruitback ?',
  'It will open this account, as your email link does. Fruitback sends a message to {account} to say so.':
    'Il ouvrira ce compte, comme votre lien par e-mail. Fruitback envoie un message à {account} pour le dire.',
  'Link this account': 'Lier ce compte',
  'Console · {browser}': 'Console · {browser}',
  // My account, the browsers of the extension (FRU-249).
  'Extension · {browser}': 'Extension · {browser}',
  'Connected {day} · used {last}': 'Connectée le {day} · utilisée {last}',
  'Disconnect the extension in {browser}': 'Déconnecter l’extension dans {browser}',
  'It stops showing notes at once. It connects again from its popup, with your approval here.':
    'Elle cesse d’afficher les notes tout de suite. Elle se reconnecte depuis son popup, avec votre accord ici.',
  'The browsers of the extension did not load.': 'Les navigateurs de l’extension ne se sont pas chargés.',
  'This extension is still connected: Fruitback did not end its session. Try again.':
    'Cette extension est toujours connectée : Fruitback n’a pas mis fin à sa session. Réessayez.',
  // The link of an invitation whose message did not leave, on its row (FRU-269).
  'The browser refused the copy. The link is {link}: copy it by hand.':
    'Le navigateur a refusé la copie. Le lien est {link} : copiez-le à la main.',
  // The guest of one site (FRU-250).
  'This site is no longer one of the workspace. Choose another one.':
    'Ce site ne fait plus partie de l’espace de travail. Choisissez-en un autre.',
  'Review {site} with {workspace}': 'Relisez {site} avec {workspace}',
  'You join as a guest: you see and leave notes on this site only. Guests are free and never see the tracker.':
    'Vous rejoignez en tant qu’invité : vous voyez et laissez des notes sur ce site seulement. Les invités sont gratuits et ne voient jamais l’outil de suivi.',
  Instance: 'Instance',
  // The views of the bar (FRU-697).
  Views: 'Vues',
  Administration: 'Administration',
  'My workspaces': 'Mes espaces de travail',
  'Fruitback Cloud': 'Fruitback Cloud',
  'Self-hosted instance': 'Instance auto-hébergée',
  'Everything this server runs. Each setting comes from the environment of the server.':
    'Tout ce que fait tourner ce serveur. Chaque réglage vient de l’environnement du serveur.',
  'The instance did not load.': 'L’instance ne s’est pas chargée.',
  Health: 'État',
  Server: 'Serveur',
  Answering: 'Répond',
  'Started just now': 'Démarré à l’instant',
  'Up for {count} min': 'En service depuis {count} min',
  'Up for {count} h': 'En service depuis {count} h',
  'Up for 1 day': 'En service depuis 1 jour',
  'Up for {count} days': 'En service depuis {count} jours',
  Database: 'Base de données',
  'Not reported': 'Non signalé',
  Mail: 'E-mail',
  'No sign-in link goes out by e-mail.': 'Aucun lien de connexion ne part par e-mail.',
  'No link sent since the server started.': 'Aucun lien envoyé depuis le démarrage du serveur.',
  'Last link sent {when}': 'Dernier lien envoyé {when}',
  'All working': 'Tous fonctionnent',
  '{count} needs a look': '{count} à vérifier',
  '{count} need a look': '{count} à vérifier',
  '{count} more': '{count} de plus',
  'Sign-in': 'Connexion',
  'How people get into this instance, in the console and in the extension.':
    'Comment on entre dans cette instance, dans la console et dans l’extension.',
  'Sent through {provider} from {sender}': 'Envoyé par {provider} depuis {sender}',
  'An OAuth app is set up.': 'Une application OAuth est configurée.',
  'Not set up yet': 'Pas encore configuré',
  'Set by {variables} in the environment.': 'Réglé par {variables} dans l’environnement.',
  'Redirect address to give Google:': 'Adresse de redirection à donner à Google :',
  'Who can create an account': 'Qui peut créer un compte',
  'Only people invited to a workspace': 'Seulement les personnes invitées dans un espace de travail',
  Anyone: 'Tout le monde',
  'Public address': 'Adresse publique',
  'Not set': 'Non défini',
  'The workspaces did not load.': 'Les espaces de travail ne se sont pas chargés.',
  'No workspace on this instance yet.': 'Aucun espace de travail sur cette instance pour l’instant.',
  Created: 'Créé',
  'Every workspace of the instance': 'Tous les espaces de travail de l’instance',
  'The first {count} of {total} workspaces.': 'Les {count} premiers des {total} espaces de travail.',
  'The owners of each workspace see that you read its list, with your address and the day.':
    'Les propriétaires de chaque espace de travail voient que vous avez lu sa liste, avec votre adresse et le jour.',
  'Show the workspaces': 'Afficher les espaces de travail',
  // Notes of the instance (FRU-273).
  'Every note left on this instance, and where it is stored now.':
    'Chaque note laissée sur cette instance, et où elle est gardée maintenant.',
  'The owners of each workspace see that you read its notes, with your address and the day.':
    'Les propriétaires de chaque espace de travail voient que vous avez lu ses notes, avec votre adresse et le jour.',
  'No note on this instance yet.': 'Aucune note sur cette instance pour l’instant.',
  'Search the text, the page, the site, the workspace, the status or the reference':
    'Chercher le texte, la page, le site, l’espace de travail, le statut ou la référence',
  'Every workspace': 'Tous les espaces de travail',
  'Notes of the instance': 'Notes de l’instance',
  'Stored in': 'Gardée dans',
  Verified: 'Vérifié',
  'Kept in {tool}. Fruitback keeps the first 64 characters.':
    'Gardée dans {tool}. Fruitback garde les 64 premiers caractères.',
  'Kept in a connector that was removed. Fruitback keeps the first 64 characters.':
    'Gardée dans un connecteur retiré. Fruitback garde les 64 premiers caractères.',
  'Every workspace on this instance, who owns it and where its notes go.':
    'Chaque espace de travail de cette instance, qui en est propriétaire et où vont ses notes.',
  'Search workspaces': 'Chercher un espace de travail',
  'Search by name or owner': 'Chercher par nom ou propriétaire',
  Show: 'Afficher',
  'All workspaces': 'Tous les espaces de travail',
  'Needs a look': 'À regarder',
  'No workspace matches this search.': 'Aucun espace de travail ne correspond à cette recherche.',
  'Workspaces of the instance': 'Espaces de travail de l’instance',
  '1 person': '1 personne',
  '{count} people': '{count} personnes',
  '1 site': '1 site',
  '1 note not delivered': '1 note non livrée',
  '{count} notes not delivered': '{count} notes non livrées',
  'Created {day}': 'Créé le {day}',
  'Owned by {owner} · created {day}': 'Propriétaire : {owner} · créé le {day}',
  'This workspace did not load.': 'Cet espace de travail ne s’est pas chargé.',
  'Where notes go': 'Où vont les notes',
  '1 note not delivered.': '1 note non livrée.',
  '{count} notes not delivered.': '{count} notes non livrées.',
  'See the notes': 'Voir les notes',
  'People · {count}': 'Personnes · {count}',
  'Manage in Users': 'Gérer dans Utilisateurs',
  'Sites · {count}': 'Sites · {count}',
  'No owner': 'Aucun propriétaire',
  Users: 'Utilisateurs',
  'Everyone who can sign in to this instance, and in which workspaces.':
    'Toutes les personnes qui peuvent se connecter à cette instance, et dans quels espaces de travail.',
  'The owners of each workspace see that you read its people, with your address and the day.':
    'Les propriétaires de chaque espace de travail voient que vous avez lu ses personnes, avec votre adresse et le jour.',
  'Search people': 'Chercher une personne',
  'Search by name or address': 'Chercher par nom ou adresse',
  'All people': 'Toutes les personnes',
  'Instance admins': 'Administrateurs de l’instance',
  'In no workspace': 'Dans aucun espace de travail',
  'The people did not load.': 'Les personnes ne se sont pas chargées.',
  'Nobody has an account on this instance yet.': 'Personne n’a de compte sur cette instance pour l’instant.',
  'Nobody matches this search.': 'Personne ne correspond à cette recherche.',
  'People of the instance': 'Personnes de l’instance',
  'Signs in with': 'Se connecte avec',
  'The first {count} of {total} people.': 'Les {count} premières des {total} personnes.',
  'Instance admin': 'Administrateur de l’instance',
  Active: 'Actif',
  Invited: 'Invité',
  None: 'Aucun',
  'Not signed in yet': 'Jamais connecté',
  'In no workspace.': 'Dans aucun espace de travail.',
  'Sees this admin and every workspace.': 'Voit cette administration et chaque espace de travail.',
  'You cannot take this role from yourself. Another instance admin can.':
    'Vous ne pouvez pas vous retirer ce rôle. Un autre administrateur de l’instance le peut.',
  'The last instance admin keeps the role. Name another admin first.':
    'Le dernier administrateur de l’instance garde le rôle. Nommez d’abord un autre administrateur.',
  'The role did not change. Try again.': 'Le rôle n’a pas changé. Réessayez.',
  'Name {name} admin': 'Nommer {name} administrateur',
  'Remove {name} as admin': 'Retirer le rôle à {name}',
  '{name} sees this admin and every workspace, and can name and remove admins. Every instance admin reads that you made this change.':
    '{name} voit cette administration et chaque espace de travail, et peut nommer et retirer des administrateurs. Chaque administrateur de l’instance lit que vous avez fait ce changement.',
  '{name} no longer sees this admin, nor the workspaces they are not a member of. Every instance admin reads that you made this change.':
    '{name} ne voit plus cette administration, ni les espaces de travail dont cette personne n’est pas membre. Chaque administrateur de l’instance lit que vous avez fait ce changement.',
  Suspended: 'Suspendu',
  'Its role shows when you open Users again.': 'Son rôle s’affiche quand vous rouvrez Utilisateurs.',
  'A suspended account is not an instance admin. Restore access first.':
    'Un compte suspendu n’est pas administrateur de l’instance. Rétablissez d’abord son accès.',
  'You cannot suspend your own account. Another instance admin can.':
    'Vous ne pouvez pas suspendre votre propre compte. Un autre administrateur de l’instance le peut.',
  'The last instance admin cannot be suspended. Name another admin first.':
    'Le dernier administrateur de l’instance ne peut pas être suspendu. Nommez d’abord un autre administrateur.',
  'The account was not suspended. Try again.': 'Le compte n’a pas été suspendu. Réessayez.',
  'The access of the account was not restored. Try again.': 'L’accès du compte n’a pas été rétabli. Réessayez.',
  'The workspace was not suspended. Try again.': 'L’espace de travail n’a pas été suspendu. Réessayez.',
  'The workspace was not restored. Try again.': 'L’espace de travail n’a pas été rétabli. Réessayez.',
  'The workspace did not change. Reload the page, then try again.':
    'L’espace de travail n’a pas changé. Rechargez la page, puis réessayez.',
  'The primary address did not change. Try again.': 'L’adresse principale n’a pas changé. Réessayez.',
  'The address was not removed. Try again.': 'L’adresse n’a pas été retirée. Réessayez.',
  '{name} cannot sign in, and every session they had ended.':
    '{name} ne peut plus se connecter, et chacune de ses sessions a pris fin.',
  Suspend: 'Suspendre',
  'Restore access': 'Rétablir l’accès',
  'Suspend {name}': 'Suspendre {name}',
  'Restore access for {name}': 'Rétablir l’accès de {name}',
  '{name} cannot sign in by any method, and their sessions of the console and of the extension end at once. Their notes stay. The owners of each of their workspaces see that you did it.':
    '{name} ne peut plus se connecter d’aucune façon, et ses sessions de la console et de l’extension prennent fin aussitôt. Ses notes restent. Les propriétaires de chacun de ses espaces de travail voient que vous l’avez fait.',
  '{name} can sign in again. Their old sessions stay ended. The owners of each of their workspaces see that you did it.':
    '{name} peut de nouveau se connecter. Ses anciennes sessions restent fermées. Les propriétaires de chacun de ses espaces de travail voient que vous l’avez fait.',

  // « Suspend » and « Restore » of a workspace (FRU-323).
  'Suspended since {day}': 'Suspendu depuis le {day}',
  'Since {day}. Its sites answer as unknown, and nothing in it changes. Its members still read it.':
    'Depuis le {day}. Ses sites répondent comme inconnus, et rien n’y change. Ses membres le lisent toujours.',
  'Its sites answer as unknown, and nothing in it changes. Its members still read it.':
    'Ses sites répondent comme inconnus, et rien n’y change. Ses membres le lisent toujours.',
  'No reason was given.': 'Aucune raison n’a été donnée.',
  'Reason: {reason}': 'Raison : {reason}',
  'Reason (optional)': 'Raison (facultative)',
  'Suspend {workspace}': 'Suspendre {workspace}',
  '{workspace} stops at once: its sites take no notes, nothing in it can change, and its notes wait to be delivered. Its members can still read it. Nothing is deleted. Its owners see that you did it.':
    '{workspace} s’arrête aussitôt : ses sites ne prennent plus de notes, rien n’y change, et ses notes attendent d’être livrées. Ses membres peuvent toujours le lire. Rien n’est supprimé. Ses propriétaires voient que vous l’avez fait.',
  Restore: 'Rétablir',
  'Restore {workspace}': 'Rétablir {workspace}',
  '{workspace} works again at once: its sites answer, its members change it again, and the notes that waited are delivered. Its owners see that you did it.':
    '{workspace} fonctionne de nouveau aussitôt : ses sites répondent, ses membres le modifient de nouveau, et les notes qui attendaient sont livrées. Ses propriétaires voient que vous l’avez fait.',
  'A reason is one line of 200 characters at most.': 'Une raison tient sur une ligne de 200 caractères au plus.',

  // A suspended workspace, as its members read it (FRU-328), and the filter of the administrator.
  'This workspace is suspended.': 'Cet espace de travail est suspendu.',
  'This workspace has been suspended since {day}.': 'Cet espace de travail est suspendu depuis le {day}.',
  'An administrator of this instance suspended it. You can still read it, but nothing in it can change, and its sites take no notes. To restore it, contact the administrator of this instance.':
    'Un administrateur de cette instance l’a suspendu. Vous pouvez toujours le lire, mais rien ne peut y changer, et ses sites ne prennent aucune note. Pour le rétablir, contactez l’administrateur de cette instance.',
  'This workspace is suspended, so nothing in it can change. Contact the administrator of this instance.':
    'Cet espace de travail est suspendu : rien ne peut y changer. Contactez l’administrateur de cette instance.',

  // The statuses of a site (FRU-371). « Stage » is « Phase »: « Étape » is the step of the setup.
  Open: 'Ouverte',
  'Closed as completed': 'Fermée, terminée',
  'Closed as not planned': 'Fermée, non prévue',
  'Closed as duplicate': 'Fermée, doublon',
  'This status did not change. Try again.': 'Ce statut n’a pas changé. Réessayez.',
  'Only an owner or an admin of the workspace sets the statuses of a site.':
    'Seul un propriétaire ou un administrateur de l’espace de travail règle les statuts d’un site.',
  'A site holds {count} statuses at most.': 'Un site a {count} statuts au plus.',
  Breadcrumb: 'Fil d’Ariane',
  'The name and the colour of each status, and the stage it belongs to. The stage decides the filters and the counts.':
    'Le nom et la couleur de chaque statut, et la phase à laquelle il appartient. La phase décide des filtres et des comptes.',
  'This site is not in the workspace any more.': 'Ce site n’est plus dans l’espace de travail.',
  'The statuses did not load': 'Les statuts n’ont pas été chargés',
  'Your statuses are safe.': 'Vos statuts ne sont pas perdus.',
  'The order did not change. Try again.': 'L’ordre n’a pas changé. Réessayez.',
  '{name} is now {position} of {total}.': '{name} est maintenant en position {position} sur {total}.',
  '{name} is back to what it was.': '{name} est revenu à son état d’origine.',
  'This status is still here. Try again.': 'Ce statut est toujours là. Réessayez.',
  '« {name} » was deleted.': '« {name} » a été supprimé.',
  '« {name} » was deleted, and its notes are in « {target} ».':
    '« {name} » a été supprimé, et ses notes sont dans « {target} ».',
  'Notes kept in Fruitback': 'Notes gardées dans Fruitback',
  GitHub: 'GitHub',
  'Five statuses are built in, one for each stage. Rename them, recolour them, or add your own.':
    'Cinq statuts sont intégrés, un par phase. Renommez-les, changez leur couleur, ou ajoutez les vôtres.',
  'A GitHub issue has four states. Rename them, recolour them, or change their stage.':
    'Un ticket GitHub a quatre états. Renommez-les, changez leur couleur ou leur phase.',
  'Add a status': 'Ajouter un statut',
  Order: 'Ordre',
  Stage: 'Phase',
  Colour: 'Couleur',
  Text: 'Texte',
  'Delete {name}': 'Supprimer {name}',
  '« {name} » goes from this site. If notes are in it, you choose where they go first.':
    '« {name} » disparaît de ce site. Si des notes y sont, vous choisissez d’abord où elles vont.',
  '« {name} » was added.': '« {name} » a été ajouté.',
  'Added by your team': 'Ajouté par votre équipe',
  'Built in': 'Intégré',
  'In GitHub: {name}': 'Dans GitHub : {name}',
  'Move {name} up': 'Monter {name}',
  'Move {name} down': 'Descendre {name}',
  'Colour of the stage': 'Couleur de la phase',
  'Edit {name}': 'Modifier {name}',
  Edit: 'Modifier',
  Delete: 'Supprimer',
  'Reset {name}': 'Rétablir {name}',
  Reset: 'Rétablir',
  Auto: 'Auto',
  Readable: 'Lisible',
  'Low contrast': 'Contraste faible',
  'Contrast {ratio}': 'Contraste {ratio}',
  'Contrast {ratio}, text colour Auto': 'Contraste {ratio}, couleur du texte Auto',
  'A swatch with no code is the colour of the stage of its status.':
    'Une pastille sans code est la couleur de la phase de son statut.',
  'Type a colour to see how its text reads.': 'Saisissez une couleur pour voir comment son texte se lit.',
  'Text on this colour: {ratio}. It reads well.': 'Texte sur cette couleur : {ratio}. Il se lit bien.',
  'Text on this colour: {ratio}. Text needs 4.5:1 at least: choose Auto, or a darker or lighter text.':
    'Texte sur cette couleur : {ratio}. Il faut 4,5:1 au moins : choisissez Auto, ou un texte plus foncé ou plus clair.',
  'New status': 'Nouveau statut',
  'Type a colour as # and six digits or letters from a to f.':
    'Saisissez une couleur sous la forme # suivi de six chiffres ou lettres de a à f.',
  'Give the status a name.': 'Donnez un nom au statut.',
  'Text needs 4.5:1 at least: choose Auto, or a darker or lighter text.':
    'Il faut 4,5:1 au moins : choisissez Auto, ou un texte plus foncé ou plus clair.',
  'Empty: « {name} », in the language of each person.': 'Vide : « {name} », dans la langue de chacun.',
  'The stage decides the filters, the counts, and when a note looks fixed.':
    'La phase décide des filtres, des comptes, et du moment où une note semble réglée.',
  'A built-in status keeps its stage: the notes with no status of their own are in it.':
    'Un statut intégré garde sa phase : les notes sans statut à elles y sont.',
  'Your colour': 'Votre couleur',
  'Hex code of the colour': 'Code hexadécimal de la couleur',
  'Auto: dark or white, whichever reads better': 'Auto : foncé ou blanc, selon ce qui se lit le mieux',
  'Hex code of the text': 'Code hexadécimal du texte',
  Preview: 'Aperçu',
  'On a light page': 'Sur une page claire',
  'On a dark page': 'Sur une page sombre',
  'Add the status': 'Ajouter le statut',
  // FRU-386: the notes of each status, on its row.
  'No notes': 'Aucune note',
  '1 note': '1 note',
  '{count} notes': '{count} notes',
  '1 note is in « {name} ».': '1 note est dans « {name} ».',
  '{count} notes are in « {name} ».': '{count} notes sont dans « {name} ».',
  'Choose where they go, then it is deleted. They take the stage of their new status.':
    'Choisissez où elles vont, puis il est supprimé. Elles prennent la phase de leur nouveau statut.',
  'Move them to': 'Les déplacer vers',
  'Move 1 note and delete': 'Déplacer 1 note et supprimer',
  'Move {count} notes and delete': 'Déplacer {count} notes et supprimer',
  // FRU-368: the states of Linear on the statuses page of a site, and the panel that links there.
  'The stage and the colour of each state of Linear are set for each site, on its statuses page.':
    'La phase et la couleur de chaque état de Linear se règlent pour chaque site, sur sa page des statuts.',
  'Statuses of {site}': 'Statuts de {site}',
  'The states of the Linear team this site sends to. Rename them, recolour them, or change their stage. A state added in Linear appears here.':
    'Les états de l’équipe Linear où ce site envoie ses notes. Renommez-les, changez leur couleur ou leur phase. Un état ajouté dans Linear apparaît ici.',
  'A status with no colour chosen here takes its colour in Linear. Off: the colours of Fruitback.':
    'Un statut sans couleur choisie ici prend sa couleur dans Linear. Désactivé : les couleurs de Fruitback.',
  'In Linear: {name}': 'Dans Linear : {name}',
  'Empty: the name in Linear, « {name} ».': 'Vide : le nom dans Linear, « {name} ».',
  "Use Linear's colours": 'Utiliser les couleurs de Linear',
  "Linear's colour": 'Couleur de Linear',
  'A text colour of your own goes with a colour of your own.':
    'Une couleur de texte à vous va avec une couleur de fond à vous.',
  'A name of one line, up to 80 characters.': 'Un nom d’une ligne, de 80 caractères au plus.',
  'Only an owner or an admin of the workspace renames a connector.':
    'Seul un propriétaire ou un admin de l’espace de travail renomme un connecteur.',
  'This connector is not connected any more. Reload the page.': 'Ce connecteur n’est plus connecté. Rechargez la page.',
  'The connector was not renamed. Try again.': 'Le connecteur n’a pas été renommé. Réessayez.',
  'Name of this connector': 'Nom de ce connecteur',
  'Empty, it is named {kind}.': 'Vide, elle s’appelle {kind}.',
  // FRU-462: the agent keys of a workspace.
  Agents: 'Agents',
  'A key lets an AI agent of your team read the notes of some sites through the MCP server of Fruitback, and reply to them when you allow it. Fruitback calls no model: the agent is yours.':
    'Une clé permet à un agent IA de votre équipe de lire les notes de certains sites par le serveur MCP de Fruitback, et d’y répondre si vous l’autorisez. Fruitback n’appelle aucun modèle : l’agent est le vôtre.',
  'Only an owner or an admin of the workspace manages its agent keys.':
    'Seul un propriétaire ou un admin de l’espace de travail gère ses clés d’agent.',
  'Add a site first': 'Ajoutez d’abord un site',
  'New key': 'Nouvelle clé',
  'Connect an AI agent': 'Connecter un agent IA',
  'The agent keys did not load.': 'Les clés d’agent ne se sont pas chargées.',
  '« {name} » is revoked.': '« {name} » est révoquée.',
  'Give the key a name of one line, up to 80 characters.':
    'Donnez à la clé un nom d’une ligne, de 80 caractères au plus.',
  'Choose from 1 to 20 sites.': 'Choisissez de 1 à 20 sites.',
  'A site you chose is not in the workspace any more. Reload the page.':
    'Un site que vous avez choisi n’est plus dans l’espace de travail. Rechargez la page.',
  'Choose from 1 to 365 days.': 'Choisissez de 1 à 365 jours.',
  'A workspace holds 20 keys at most. Revoke one to create another.':
    'Un espace de travail a 20 clés au plus. Révoquez-en une pour en créer une autre.',
  'The key was not created. Try again.': 'La clé n’a pas été créée. Réessayez.',
  'Give the key a name.': 'Donnez un nom à la clé.',
  'Choose at least one site.': 'Choisissez au moins un site.',
  'New agent key': 'Nouvelle clé d’agent',
  'Its replies are signed with it, beside « Agent ».': 'Ses réponses sont signées de ce nom, à côté de « Agent ».',
  'Everyone reads its notes': 'Tout le monde lit ses notes',
  'Members read its notes': 'Les membres lisent ses notes',
  'The key reads no note of another site. 20 at most.': 'La clé ne lit aucune note d’un autre site. 20 au plus.',
  'What the agent can do': 'Ce que l’agent peut faire',
  'Read the notes': 'Lire les notes',
  'Their text, page, element, component, file and line, picture, replies and status.':
    'Leur texte, page, élément, composant, fichier et ligne, capture, réponses et statut.',
  'Read, reply and change the tasks': 'Lire, répondre et changer les tâches',
  'A reply says it is from an agent. A status is set only on a note that Fruitback keeps.':
    'Une réponse dit qu’elle vient d’un agent. Un statut ne change que sur une note que garde Fruitback.',
  'Expires after (days)': 'Expire après (jours)',
  'Between 1 and 365 days. Every key expires.': 'Entre 1 et 365 jours. Toute clé expire.',
  'Expires on {day}. Between 1 and 365 days. Every key expires.':
    'Expire le {day}. Entre 1 et 365 jours. Toute clé expire.',
  'Only the notes of known people': 'Seulement les notes de personnes connues',
  'On a site that everyone reads, the agent does not see a note of a visitor: anybody can write one, and an agent can obey its text. Turn it off only knowing that.':
    'Sur un site que tout le monde lit, l’agent ne voit pas la note d’un visiteur : n’importe qui peut en écrire une, et un agent peut obéir à son texte. Désactivez-le en le sachant.',
  'Creating…': 'Création…',
  'Create the key': 'Créer la clé',
  '« {name} » is created': '« {name} » est créée',
  'Copy the key now: Fruitback shows it only once, and keeps only its digest.':
    'Copiez la clé maintenant : Fruitback ne la montre qu’une fois, et n’en garde que l’empreinte.',
  'Copy the key': 'Copier la clé',
  'Connect Claude Code': 'Connecter Claude Code',
  'Run this line where Claude Code runs. It holds the key: paste it nowhere else.':
    'Lancez cette ligne là où tourne Claude Code. Elle contient la clé : ne la collez nulle part ailleurs.',
  'The line that connects Claude Code': 'La ligne qui connecte Claude Code',
  'Copy the line': 'Copier la ligne',
  'Another agent, in CI or in the cloud': 'Un autre agent, en CI ou dans le cloud',
  'The browser refused the copy. Select the key above and copy it by hand.':
    'Le navigateur a refusé la copie. Sélectionnez la clé ci-dessus et copiez-la à la main.',
  'No agent key yet': 'Aucune clé d’agent',
  'Create one for each agent: Claude Code on a laptop, a job of your CI, a cloud agent. Revoking one stops that agent alone.':
    'Créez-en une par agent : Claude Code sur un portable, un job de votre CI, un agent dans le cloud. En révoquer une n’arrête que cet agent.',
  '« {name} » ends in {count} days. Its agent stops then: create a new key, give it to the agent, then revoke this one.':
    '« {name} » prend fin dans {count} jours. Son agent s’arrête alors : créez une nouvelle clé, donnez-la à l’agent, puis révoquez celle-ci.',
  '{count} keys end within 7 days. Their agents stop then: create new keys, give them to the agents, then revoke the old ones.':
    '{count} clés prennent fin dans 7 jours ou moins. Leurs agents s’arrêtent alors : créez de nouvelles clés, donnez-les aux agents, puis révoquez les anciennes.',
  'Agent keys': 'Clés d’agent',
  '{count} of 20 keys.': '{count} clés sur 20.',
  'The key was not revoked. Try again.': 'La clé n’a pas été révoquée. Réessayez.',
  'Created on {day}': 'Créée le {day}',
  Can: 'Peut',
  'Notes of known people only': 'Notes de personnes connues seulement',
  'Every note, a visitor’s too': 'Toutes les notes, celles des visiteurs aussi',
  'Last used': 'Dernier usage',
  'Never used': 'Jamais utilisée',
  Ends: 'Fin',
  'Ends in {count} days': 'Prend fin dans {count} jours',
  Ended: 'Terminée',
  'On {day}': 'Le {day}',
  Writes: 'Écritures',
  Revoke: 'Révoquer',
  'Revoke « {name} »': 'Révoquer « {name} »',
  'An agent that uses this key is refused from its next request, and the key never works again. What it wrote stays in the threads of the notes.':
    'Un agent qui utilise cette clé est refusé dès sa prochaine requête, et la clé ne fonctionne plus jamais. Ce qu’elle a écrit reste dans les fils des notes.',
  'Replied to a note': 'A répondu à une note',
  'Changed the fields of a task': 'A changé les champs d’une tâche',
  'Wrote a task': 'A écrit une tâche',
  // FRU-780: the right « sites » of an agent key, in « New key », the consent of OAuth and the log.
  'Created a site': 'A créé un site',
  'Changed a site': 'A modifié un site',
  'Sites of the workspace': 'Sites de l’espace de travail',
  'Manage sites': 'Gérer les sites',
  'List, read, create and change the sites. Never delete one.':
    'Lister, lire, créer et modifier les sites. Jamais en supprimer un.',
  'Only while you are an owner or an admin. A site the agent creates is added to this key, 20 sites at most.':
    'Seulement tant que vous êtes propriétaire ou administrateur. Un site que l’agent crée s’ajoute à cette clé, 20 sites au plus.',
  'Only while you are an owner or an admin. A site the agent creates is added to this connection, 20 sites at most.':
    'Seulement tant que vous êtes propriétaire ou administrateur. Un site que l’agent crée s’ajoute à cette connexion, 20 sites au plus.',
  'Set the status to « {status} »': 'A passé le statut à « {status} »',
  'Writes of {name}': 'Écritures de {name}',
  'What this key wrote': 'Ce que cette clé a écrit',
  'The writes of this key did not load.': 'Les écritures de cette clé ne se sont pas chargées.',
  'This key wrote nothing yet. A key that only reads never writes.':
    'Cette clé n’a encore rien écrit. Une clé qui ne fait que lire n’écrit jamais.',
  'The last 100 writes are listed.': 'Les 100 dernières écritures sont listées.',
  'A reply shows in the thread of its note as « Agent », beside the name of the key. A status can be set back on the page of the note.':
    'Une réponse apparaît dans le fil de sa note avec « Agent », à côté du nom de la clé. Un statut se remet sur la page de la note.',
  'Keys that let an AI agent of your team read the notes of some sites, and reply to them.':
    'Les clés qui permettent à un agent IA de votre équipe de lire les notes de certains sites, et d’y répondre.',
  'Manage the agent keys': 'Gérer les clés d’agent',
  // FRU-503: the settings of a workspace hold what an agent needs.
  'A key for each agent.': 'Une clé pour chaque agent.',
  'To start an agent when a note arrives: an address of your team that receives the call.':
    'Pour lancer un agent quand une note arrive : une adresse de votre équipe qui reçoit l’appel.',
  'Then, site by site, when to call it.': 'Puis, site par site, quand l’appeler.',
  'The sites of the workspace did not load.': 'Les sites de l’espace de travail ne se sont pas chargés.',
  'The workspace has no site yet.': 'L’espace de travail n’a pas encore de site.',
  'Start an agent, by site': 'Lancer un agent, par site',
  'Start an agent on {site}': 'Lancer un agent sur {site}',
  // FRU-468: a site starts an agent.
  'Call of an agent': 'Appel d’un agent',
  'Note edited by its author': 'Note modifiée par son auteur',
  'Note withdrawn by its author': 'Note retirée par son auteur',
  'Note moved by its author': 'Note déplacée par son auteur',
  'Status of the task changed': 'Statut de la tâche changé',
  'Reply to the note': 'Réponse à la note',
  'Reply to this note': 'Répondre à cette note',
  'Reply, it posts to {place} too': 'Répondre, la réponse part aussi dans {place}',
  Send: 'Envoyer',
  'The reply is too long: {max} characters at most.': 'La réponse est trop longue : {max} caractères au plus.',
  'This note takes no reply.': 'Cette note ne prend pas de réponse.',
  'The reply did not leave. Your text is kept: try again in a moment.':
    'La réponse n’est pas partie. Votre texte est gardé : réessayez dans un instant.',
  'Fields of the task changed': 'Champs de la tâche changés',
  'This address is not in the workspace any more. Choose another one.':
    'Cette adresse n’est plus dans l’espace de travail. Choisissez-en une autre.',
  'Only an owner or an admin of the workspace starts an agent from a site.':
    'Seul un propriétaire ou un admin de l’espace de travail lance un agent depuis un site.',
  'The trigger was not saved. Try again.': 'Le déclencheur n’a pas été enregistré. Réessayez.',
  'Start an agent': 'Lancer un agent',
  'When a note arrives, Fruitback can call an address of your team that starts your agent, such as a GitHub workflow that runs Claude Code, or a cloud agent. The call carries the id of the note, never its text: the agent reads the note through the MCP server, with its key.':
    'Quand une note arrive, Fruitback peut appeler une adresse de votre équipe qui lance votre agent, comme un workflow GitHub où tourne Claude Code, ou un agent dans le cloud. L’appel porte l’id de la note, jamais son texte : l’agent lit la note par le serveur MCP, avec sa clé.',
  'The trigger of this site did not load.': 'Le déclencheur de ce site ne s’est pas chargé.',
  '1 call did not arrive at {host}. Fruitback tries again; you can try now from the address.':
    '1 appel n’est pas arrivé à {host}. Fruitback réessaie ; vous pouvez réessayer depuis l’adresse.',
  '{count} calls did not arrive at {host}. Fruitback tries again; you can try now from the address.':
    '{count} appels ne sont pas arrivés à {host}. Fruitback réessaie ; vous pouvez réessayer depuis l’adresse.',
  'See the calls': 'Voir les appels',
  'The workspace has no address that receives yet. Connect one, then come back here.':
    'L’espace de travail n’a encore aucune adresse qui reçoit. Connectez-en une, puis revenez ici.',
  'Connect an address': 'Connecter une adresse',
  'Start an agent when a note arrives': 'Lancer un agent quand une note arrive',
  'On. A call waits in the queue of the address when it fails, and is tried again.':
    'Activé. Un appel qui échoue attend dans la file de l’adresse, et est réessayé.',
  'Off. Nothing is called.': 'Désactivé. Rien n’est appelé.',
  Call: 'Appeler',
  'An address of the workspace that receives, a Claude Code routine or a Cursor agent (Connectors). Fruitback signs each call to an address with its secret.':
    'Une adresse de l’espace de travail qui reçoit, une routine Claude Code ou un agent Cursor (Connecteurs). Fruitback signe chaque appel vers une adresse avec son secret.',
  'A note of a known person arrives': 'Une note d’une personne connue arrive',
  'A member, or a reviewer your site identified. A note of a visitor starts nothing: anybody can write one.':
    'Un membre, ou un relecteur que votre site a identifié. La note d’un visiteur ne lance rien : n’importe qui peut en écrire une.',
  'A person of the team moves a note to To do': 'Une personne de l’équipe passe une note en À faire',
  'Only a note that Fruitback keeps: a note in a tracker takes its status there. An agent that sets a status starts nothing.':
    'Seulement une note que garde Fruitback : une note dans un outil de suivi y prend son statut. Un agent qui change un statut ne lance rien.',
  'What the call carries': 'Ce que porte l’appel',
  'Your agent opens a pull request for review, and never pushes to a branch that deploys: the guide says how.':
    'Votre agent ouvre une pull request à relire, et ne pousse jamais sur une branche qui déploie : le guide dit comment.',
  'Start an agent on a note': 'Lancer un agent sur une note',
  'Saved.': 'Enregistré.',
  'The addresses of the workspace did not load.': 'Les adresses de l’espace de travail ne se sont pas chargées.',

  // The guide of the extension, under step 3 of the setup (FRU-486). The names of the controls of the
  // extension read as the extension draws them in French: `guide-steps.test.ts` compares them.
  'The extension, step by step': 'L’extension, pas à pas',
  'Captures of the extension {version}': 'Captures de l’extension {version}',
  'Install the extension. A Fruitback tab opens: choose {signIn} there.':
    'Installez l’extension. Un onglet Fruitback s’ouvre : choisissez-y {signIn}.',
  'The tab that opens at install, with Sign in with email':
    'L’onglet qui s’ouvre à l’installation, avec Se connecter par e-mail',
  'A tab of the console opens with a word. Check that the Fruitback tab shows the same word, then press {connect}.':
    'Un onglet de la console s’ouvre avec un mot. Vérifiez que l’onglet Fruitback affiche le même mot, puis appuyez sur {connect}.',
  'The console shows the word to check, and Connect Chrome':
    'La console affiche le mot à vérifier, et Connecter Chrome',
  'Back on the Fruitback tab, press {turnOn}. Chrome asks once for access to that site: allow it.':
    'De retour sur l’onglet Fruitback, appuyez sur {turnOn}. Chrome demande une fois l’accès à ce site : autorisez-le.',
  'The Fruitback tab, signed in, with Turn on and the address of the site':
    'L’onglet Fruitback, connecté, avec Activer sur et l’adresse du site',
  'The site opens, ready for a note: click the part of the page it is about, write what should change, then send it.':
    'Le site s’ouvre, prêt pour une note : cliquez sur la partie de la page qu’elle concerne, écrivez ce qui doit changer, puis envoyez-la.',
  'A note written on an element of the site': 'Une note écrite sur un élément du site',
  'Later, the Fruitback icon in the toolbar opens the same tools on any site of your team: {leave} starts a note.':
    'Plus tard, l’icône Fruitback de la barre d’outils ouvre les mêmes outils sur tout site de votre équipe : {leave} commence une note.',
  'The popup on a site that is on, with Leave a note':
    'La fenêtre de Fruitback sur un site activé, avec Laisser une note',
  'Sign in with email': 'Se connecter par e-mail',
  'Turn on {site}': 'Activer sur {site}',
  // Connect an agent with OAuth (FRU-467).
  'An app connected with OAuth, as a connector of claude.ai, is listed here too: it has no key to copy.':
    'Une application connectée par OAuth, comme un connecteur de claude.ai, est listée ici aussi : elle n’a pas de clé à copier.',
  'OAuth · {host}': 'OAuth · {host}',
  'Approved on {day}': 'Approuvée le {day}',
  '{host} is refused from its next request, and its tokens never work again. To connect it again, its connector asks you again. What it wrote stays in the threads of the notes.':
    '{host} est refusé dès sa prochaine requête, et ses jetons ne fonctionnent plus jamais. Pour se reconnecter, son connecteur vous redemande. Ce qu’il a écrit reste dans les fils des notes.',
  'Connect an agent': 'Connecter un agent',
  '{host} is connected': '{host} est connecté',
  '{host} is not connected': '{host} n’est pas connecté',
  'Going back to {host}…': 'Retour à {host}…',
  'A request works for ten minutes, and is answered once. Start again from the app that asked.':
    'Une demande fonctionne dix minutes, et reçoit une seule réponse. Recommencez depuis l’application qui l’a faite.',
  'This workspace holds 20 agents already. Revoke one in Agents, then start again.':
    'Cet espace de travail a déjà 20 agents. Révoquez-en un dans Agents, puis recommencez.',
  'A site you ticked is gone. Read the page again.': 'Un site que vous avez coché n’existe plus. Rechargez la page.',
  'Only an owner or an admin of this workspace can connect an agent to it.':
    'Seul un propriétaire ou un admin de cet espace de travail peut y connecter un agent.',
  'It ends on {day}. Revoke it at any time in Workspace settings › Agents.':
    'Il prend fin le {day}. Révoquez-le à tout moment dans Réglages de l’espace de travail › Agents.',
  'Tick at least one site.': 'Cochez au moins un site.',
  'Calls itself « {name} »': 'Se nomme « {name} »',
  '{host} asks to read the notes of your sites through the MCP server of Fruitback, as an agent of your team.':
    '{host} demande à lire les notes de vos sites par le serveur MCP de Fruitback, comme un agent de votre équipe.',
  'Signed in as {email}.': 'Connecté en tant que {email}.',
  'Not you?': 'Pas vous ?',
  'Only an owner or an admin of a workspace can connect an agent. Ask one of them to connect it.':
    'Seul un propriétaire ou un admin d’un espace de travail peut connecter un agent. Demandez-le à l’un d’eux.',
  Deny: 'Refuser',
  'The agent reaches this workspace, never another.': 'L’agent atteint cet espace de travail, jamais un autre.',
  'Sites it reads': 'Sites qu’il lit',
  'What it can do': 'Ce qu’il peut faire',
  Read: 'Lire',
  'The notes, their replies and their status.': 'Les notes, leurs réponses et leur statut.',
  'Read and write': 'Lire et écrire',
  'It also replies in a thread, and sets a status. Its replies say « Agent ».':
    'Il répond aussi dans un fil, et change un statut. Ses réponses disent « Agent ».',
  '{host} asked to read only: the notes, their replies and their status.':
    '{host} a demandé à lire seulement : les notes, leurs réponses et leur statut.',
  'Ends after, in days': 'Prend fin après, en jours',
  'From 1 to 365 days, as an agent key.': 'De 1 à 365 jours, comme une clé d’agent.',
  'On a site that everyone reads, the agent does not read the notes of visitors: anybody can write one.':
    'Sur un site que tout le monde lit, l’agent ne lit pas les notes des visiteurs : n’importe qui peut en écrire une.',
  'You can revoke it at any time in Workspace settings › Agents. It stops at once.':
    'Vous pouvez le révoquer à tout moment dans Réglages de l’espace de travail › Agents. Il s’arrête aussitôt.',
  'Allowing…': 'Autorisation…',
  'Allow {host}': 'Autoriser {host}',
  'You go back to {address}': 'Vous revenez à {address}',
  'An app asks to connect to Fruitback as an agent of your team. Sign in to answer it.':
    'Une application demande à se connecter à Fruitback comme agent de votre équipe. Connectez-vous pour lui répondre.',
  'Open it in this browser: this page comes back to the question. The link works once, for fifteen minutes.':
    'Ouvrez-le dans ce navigateur : cette page revient à la question. Le lien fonctionne une fois, pendant quinze minutes.',
  Advanced: 'Avancé',
  'Each pin shows how a note in that status looks on the page. The 3 is an example number.':
    'Chaque repère montre à quoi ressemble une note de ce statut sur la page. Le 3 est un numéro d’exemple.',
  'More teams of {source}…': 'Plus d’équipes de {source}…',
  '{source} did not answer with more teams. Try again.': '{source} n’a pas répondu avec d’autres équipes. Réessayez.',
  Version: 'Version',
  'This server runs Fruitback {version}.': 'Ce serveur fait tourner Fruitback {version}.',
  'Fruitback {version} is out.': 'Fruitback {version} est disponible.',
  'New release': 'Nouvelle version',
  'How to update': 'Comment mettre à jour',
  Dismiss: 'Masquer',
  'Back up every database first. Then, where docker-compose.yml is, run:':
    'Sauvegardez d’abord chaque base de données. Puis, là où se trouve docker-compose.yml, lancez :',
  'If FRUITBACK_IMAGE or FRUITBACK_CONSOLE_IMAGE in .env names a version such as 1.4.2, or a digest, set it to {version} before you run them: the pull keeps the image it names.':
    'Si FRUITBACK_IMAGE ou FRUITBACK_CONSOLE_IMAGE dans .env nomme une version comme 1.4.2, ou un digest, remplacez-la par {version} avant de les lancer : le pull garde l’image qu’elle nomme.',
  'The commands that update the instance': 'Les commandes qui mettent à jour l’instance',
  'Copy the commands': 'Copier les commandes',
  'What changed': 'Ce qui a changé',
  'Upgrade guide': 'Guide de mise à jour',
  'The browser refused the copy. Select the commands above and copy them by hand.':
    'Le navigateur a refusé la copie. Sélectionnez les commandes ci-dessus et copiez-les à la main.',
  // FRU-594: a Claude Code routine, what the trigger of a site calls.
  'Claude Code routine': 'Routine Claude Code',
  'Trigger {id}': 'Déclencheur {id}',
  'This is not the Fire URL of a routine. Copy it from claude.ai/code/routines: it starts with https://api.anthropic.com/v1/claude_code/routines/.':
    'Ce n’est pas la Fire URL d’une routine. Copiez-la depuis claude.ai/code/routines : elle commence par https://api.anthropic.com/v1/claude_code/routines/.',
  'This is not a token of a routine. Generate one in the API trigger of the routine, and paste it.':
    'Ce n’est pas un jeton de routine. Générez-en un dans le déclencheur API de la routine, puis collez-le.',
  'The routine could not be kept just now. Try again.': 'La routine n’a pas pu être enregistrée. Réessayez.',
  'Fire URL': 'Fire URL',
  'In the routine, at claude.ai/code/routines: Edit, then Trigger, then API.':
    'Dans la routine, sur claude.ai/code/routines : Modifier, puis Déclencheur, puis API.',
  Token: 'Jeton',
  'Shown once by claude.ai when you generate it. It starts this routine only. Fruitback keeps it encrypted.':
    'Montré une seule fois par claude.ai quand vous le générez. Il ne lance que cette routine. Fruitback le garde chiffré.',
  'The routine answered {status}': 'La routine a répondu {status}',
  'The triggers that call it stop, and the calls that waited are not sent.':
    'Les déclencheurs qui l’appellent s’arrêtent, et les appels en attente ne partent pas.',
  'The routine refused its token. Generate a new token at claude.ai/code/routines, then connect the routine again.':
    'La routine a refusé son jeton. Générez un nouveau jeton sur claude.ai/code/routines, puis connectez la routine à nouveau.',
  // FRU-627: `/fire` answered 404.
  'Since {when}, claude.ai says that this routine or its API trigger is gone, and the calls do not start it. Add an API trigger to a routine at claude.ai/code/routines, connect it here and choose it on the sites, then disconnect this one.':
    'Depuis {when}, claude.ai dit que cette routine ou son déclencheur d’API n’existe plus, et les appels ne la lancent pas. Ajoutez un déclencheur d’API à une routine sur claude.ai/code/routines, connectez-la ici et choisissez-la sur les sites, puis déconnectez celle-ci.',
  '{place} is gone, and the calls of this site do not start it. Connect the routine again from the connectors.':
    '{place} n’existe plus, et les appels de ce site ne la lancent pas. Connectez la routine à nouveau depuis les connecteurs.',
  'The trigger of a site calls it when a note arrives. The call carries ids only: the routine reads the notes through the MCP server.':
    'Le déclencheur d’un site l’appelle quand une note arrive. L’appel ne porte que des identifiants : la routine lit les notes par le serveur MCP.',
  'Set up the routine': 'Configurer la routine',
  Sessions: 'Sessions',
  'No call started the routine yet.': 'Aucun appel n’a encore lancé la routine.',
  'Session started': 'Session lancée',
  'Open the session': 'Ouvrir la session',
  'Calls that did not start it': 'Appels qui ne l’ont pas lancée',
  'Every call arrived.': 'Tous les appels sont arrivés.',
  'Starts a routine of your team when the trigger of a site calls it. The routine reads the notes through the MCP server.':
    'Lance une routine de votre équipe quand le déclencheur d’un site l’appelle. La routine lit les notes par le serveur MCP.',
  // FRU-596: a Cursor Cloud Agent, what the trigger of a site calls too.
  'Cursor agent': 'Agent Cursor',
  'Repository {name}': 'Dépôt {name}',
  'A Cloud Agent of Cursor starts': 'Un Cloud Agent de Cursor démarre',
  'Starts a Cloud Agent of Cursor on your repository when the trigger of a site calls it. It reads the notes of that call only, with a key that ends after one hour.':
    'Lance un Cloud Agent de Cursor sur votre dépôt quand le déclencheur d’un site l’appelle. Il ne lit que les notes de cet appel, avec une clé qui expire au bout d’une heure.',
  'This is not an API key of Cursor. Make one in the dashboard of Cursor, and paste it whole.':
    'Ce n’est pas une clé d’API de Cursor. Créez-en une dans le tableau de bord de Cursor, puis collez-la en entier.',
  'This is not the address of a repository. Use its https:// address, with its owner and its name: https://github.com/acme/shop.':
    'Ce n’est pas l’adresse d’un dépôt. Utilisez son adresse https://, avec son propriétaire et son nom : https://github.com/acme/shop.',
  'This is not the name of a branch or of a commit. Leave it empty to start from the default branch.':
    'Ce n’est pas le nom d’une branche ni d’un commit. Laissez vide pour partir de la branche par défaut.',
  'The Cursor agent could not be kept just now. Try again.': 'L’agent Cursor n’a pas pu être enregistré. Réessayez.',
  'API key': 'Clé d’API',
  'A key of a user, or of a service account that may start agents, in the dashboard of Cursor. Fruitback keeps it encrypted, and sends it to api.cursor.com only.':
    'Une clé d’utilisateur, ou d’un compte de service qui peut lancer des agents, dans le tableau de bord de Cursor. Fruitback la garde chiffrée, et ne l’envoie qu’à api.cursor.com.',
  Repository: 'Dépôt',
  'The account of the key must read it. The agent opens a pull request there.':
    'Le compte de la clé doit pouvoir le lire. L’agent y ouvre une pull request.',
  'Branch to start from (optional)': 'Branche de départ (facultatif)',
  'Empty: the default branch of the repository.': 'Vide : la branche par défaut du dépôt.',
  'Reply on the notes': 'Répondre sur les notes',
  'The agent may answer in the thread of each note it was started for, as « Cursor agent ». It reads no other note.':
    'L’agent peut répondre dans le fil de chaque note pour laquelle il a été lancé, sous le nom « Cursor agent ». Il ne lit aucune autre note.',
  'Cursor refused its API key. Make a new key in Cursor, then connect Cursor again.':
    'Cursor a refusé sa clé d’API. Créez une nouvelle clé dans Cursor, puis connectez Cursor à nouveau.',
  'The API key of Cursor may not start this agent: check its plan, its scope and that its account reads the repository.':
    'La clé d’API de Cursor ne peut pas lancer cet agent : vérifiez son abonnement, sa portée, et que son compte lit le dépôt.',
  'The trigger of a site calls it when a note arrives. The call carries ids only, and a key that reads the notes of that call for one hour.':
    'Le déclencheur d’un site l’appelle quand une note arrive. L’appel ne porte que des identifiants, et une clé qui lit les notes de cet appel pendant une heure.',
  'Set up the Cursor agent': 'Configurer l’agent Cursor',
  'No call started an agent yet.': 'Aucun appel n’a encore lancé d’agent.',
  'Agent started': 'Agent lancé',
  'Open the agent': 'Ouvrir l’agent',
  'Calls that did not start one': 'Appels qui n’en ont pas lancé',
  'Cursor answered {status}': 'Cursor a répondu {status}',
  // FRU-770: the recipe of Cursor in « Start an agent ».
  Cursor: 'Cursor',
  'A note of a known person starts a Cursor Cloud Agent that opens a pull request.':
    'Une note d’une personne connue lance un Cloud Agent de Cursor qui ouvre une pull request.',
  'This Cursor agent is not in the workspace any more. Connect it again at step 3.':
    'Cet agent Cursor n’est plus dans l’espace. Connectez-le de nouveau à l’étape 3.',
  'Make an API key in Cursor': 'Créez une clé d’API dans Cursor',
  'Cursor starts each agent with this key. No agent key to make: Fruitback gives each run a key of its own, which reads the notes of that call only, for one hour.':
    'Cursor lance chaque agent avec cette clé. Aucune clé d’agent à créer : Fruitback donne à chaque lancement sa propre clé, qui ne lit que les notes de cet appel, pendant une heure.',
  'Choose the repository and its branch': 'Choisissez le dépôt et sa branche',
  'The agent works on a copy of this repository in the cloud of Cursor, and opens a pull request there.':
    'L’agent travaille sur une copie de ce dépôt dans le cloud de Cursor, et y ouvre une pull request.',
  'Choose if the agent replies, and connect': 'Choisissez si l’agent répond, puis connectez',
  'Cursor is connected to {repository}.': 'Cursor est connecté à {repository}.',
  'Or call a Cursor agent already connected, at step 4.': 'Ou appelez à l’étape 4 un agent Cursor déjà connecté.',
  'Connect Cursor first, at step 3.': 'Connectez d’abord Cursor, à l’étape 3.',
  'This site calls {place} today. Turning it on here calls the Cursor agent instead.':
    'Ce site appelle {place} aujourd’hui. L’activer ici appelle l’agent Cursor à la place.',
  // FRU-595: the recipes that start an agent with no code.
  'An agent of Linear': 'Un agent de Linear',
  'Each note becomes a Linear issue. Delegate it to an agent your Linear workspace installed.':
    'Chaque note devient un ticket Linear. Déléguez-le à un agent installé dans votre espace Linear.',
  'Claude Code in GitHub Actions': 'Claude Code dans GitHub Actions',
  'Each note becomes a GitHub issue, and a workflow of your repository opens a pull request for it.':
    'Chaque note devient un ticket GitHub, et un workflow de votre dépôt ouvre une pull request pour elle.',
  'No code': 'Sans code',
  'Open the recipe': 'Ouvrir la recette',
  'Open the recipe: {name}': 'Ouvrir la recette : {name}',
  // FRU-593: the section « Start an agent » of Connectors, and the steps of each recipe.
  'Claude Code': 'Claude Code',
  'A note of a known person starts a Claude Code session that opens a pull request.':
    'Une note d’une personne connue lance une session Claude Code qui ouvre une pull request.',
  'Beta at the provider': 'Bêta chez le fournisseur',
  'A recipe is a guided way to an agent of your team: the agent works on the notes, and opens a pull request for review. Fruitback calls no model.':
    'Une recette est un chemin guidé vers un agent de votre équipe : l’agent travaille sur les notes, et ouvre une pull request à relire. Fruitback n’appelle aucun modèle.',
  'No field here: no secret goes to Fruitback.': 'Aucun champ ici : aucun secret ne va à Fruitback.',
  'The whole recipe, in the guide': 'La recette entière, dans le guide',
  done: 'fait',
  'This routine is not in the workspace any more. Connect it again at step 3.':
    'Cette routine n’est plus dans l’espace. Connectez-la de nouveau à l’étape 3.',
  'Give the routine access to Fruitback': 'Donnez à la routine l’accès à Fruitback',
  'The routine reads the notes through the MCP server of Fruitback. Add it to the routine as a connector, with OAuth, or with an agent key.':
    'La routine lit les notes par le serveur MCP de Fruitback. Ajoutez-le à la routine comme connecteur, avec OAuth, ou avec une clé d’agent.',
  'Address of the MCP server': 'Adresse du serveur MCP',
  'Make an agent key': 'Créer une clé d’agent',
  'Make the routine at claude.ai': 'Créez la routine sur claude.ai',
  'At claude.ai/code/routines, make a routine with the repository to fix and this prompt. Then open Edit, Trigger, API: copy the Fire URL, and generate a token.':
    'Sur claude.ai/code/routines, créez une routine avec le dépôt à corriger et ce prompt. Puis ouvrez Edit, Trigger, API : copiez la Fire URL, et générez un jeton.',
  'Prompt of the routine': 'Prompt de la routine',
  'Copy the prompt': 'Copier le prompt',
  'The browser refused the copy. Select the prompt above and copy it by hand.':
    'Le navigateur a refusé la copie. Sélectionnez le prompt ci-dessus et copiez-le à la main.',
  'Paste the Fire URL and the token': 'Collez la Fire URL et le jeton',
  '{name} is connected.': '{name} est connectée.',
  'Or call a routine already connected, at step 4.': 'Ou appelez à l’étape 4 une routine déjà connectée.',
  'Choose the site and the moment': 'Choisissez le site et le moment',
  'Connect the routine first, at step 3.': 'Connectez d’abord la routine, à l’étape 3.',
  'The sites did not load. Close this recipe, and try again.':
    'Les sites ne se sont pas chargés. Fermez cette recette, et réessayez.',
  'This site calls {place} today. Turning it on here calls the routine instead.':
    'Ce site appelle {place} aujourd’hui. L’activer ici appelle la routine à la place.',
  'Turn on for this site': 'Activer pour ce site',
  'On. {site} calls {routine}.': 'Activé. {site} appelle {routine}.',
  'See it on the page of the site': 'Le voir sur la page du site',
  'Send the notes of a site to {source}': 'Envoyez les notes d’un site vers {source}',
  '{source} is connected. Choose it where the notes of a site go: each note becomes an issue with the label fruitback.':
    '{source} est connecté. Choisissez-le là où vont les notes d’un site : chaque note devient un ticket avec le label fruitback.',
  'Connect {source}, then choose it where the notes of a site go. Each note becomes an issue with the label fruitback.':
    'Connectez {source}, puis choisissez-le là où vont les notes d’un site. Chaque note devient un ticket avec le label fruitback.',
  'Connect {source}': 'Connecter {source}',
  'Install an agent in Linear': 'Installez un agent dans Linear',
  'From the integrations of Linear. An agent is not a paid seat of Linear, but its provider may charge for it.':
    'Depuis les intégrations de Linear. Un agent n’est pas un siège payant de Linear, mais son fournisseur peut le facturer.',
  'Delegate an issue to the agent': 'Déléguez un ticket à l’agent',
  'Assign the issue to the agent: Linear keeps a person as its owner, and the agent starts a session on it. A triage rule of Linear can do it for each issue with the label fruitback.':
    'Assignez le ticket à l’agent : Linear garde une personne comme responsable, et l’agent lance une session dessus. Une règle de triage de Linear peut le faire pour chaque ticket qui porte le label fruitback.',
  'Install the Claude GitHub App': 'Installez l’App GitHub de Claude',
  'On the repository, then add the secret ANTHROPIC_API_KEY, or CLAUDE_CODE_OAUTH_TOKEN for a Claude subscription.':
    'Sur le dépôt, puis ajoutez le secret ANTHROPIC_API_KEY, ou CLAUDE_CODE_OAUTH_TOKEN pour un abonnement Claude.',
  'The Claude GitHub App': 'L’App GitHub de Claude',
  'Add this workflow to the repository': 'Ajoutez ce workflow au dépôt',
  'In .github/workflows/fruitback-notes.yml. It runs on each issue with the label fruitback, and opens a pull request for review.':
    'Dans .github/workflows/fruitback-notes.yml. Il tourne sur chaque ticket qui porte le label fruitback, et ouvre une pull request à relire.',
  'The workflow': 'Le workflow',
  'Copy the workflow': 'Copier le workflow',
  'The browser refused the copy. Select the workflow above and copy it by hand.':
    'Le navigateur a refusé la copie. Sélectionnez le workflow ci-dessus et copiez-le à la main.',
  'fruitback-app[bot] is the App of Fruitback Cloud. On your own Fruitback, write the name of your App followed by [bot].':
    'fruitback-app[bot] est l’App de Fruitback Cloud. Sur votre propre Fruitback, écrivez le nom de votre App suivi de [bot].',

  // FRU-621: what every connector of a plugin says, with the name of its service.
  'Use a token': 'Utiliser un jeton',
  'Going to {source}…': 'Vers {source}…',
  'The operator of this Fruitback has not set up {source}.': 'L’opérateur de ce Fruitback n’a pas configuré {source}.',
  'You declined access in {source}, so it is not connected. Press Connect to try again.':
    'Vous avez refusé l’accès dans {source} : il n’est pas connecté. Appuyez sur Connecter pour réessayer.',
  '{source} was not connected: this workspace is suspended.':
    '{source} n’a pas été connecté : cet espace de travail est suspendu.',
  '{source} was not connected. Start again from « Connect ».':
    '{source} n’a pas été connecté. Recommencez depuis « Connecter ».',
  '{source} refused this token. Copy it again from {source}, then try again.':
    '{source} a refusé ce jeton. Copiez-le de nouveau depuis {source}, puis réessayez.',
  '{source} knows this token, and it may not reach what Fruitback needs. Check its access, then try again.':
    '{source} connaît ce jeton, mais il n’atteint pas ce dont Fruitback a besoin. Vérifiez ses accès, puis réessayez.',
  '{source} did not answer just now. Your token is not kept: try again in a minute.':
    '{source} n’a pas répondu. Votre jeton n’est pas gardé : réessayez dans une minute.',
  'This Fruitback cannot connect {source} yet. Its operator must set it up.':
    'Ce Fruitback ne peut pas encore connecter {source}. Son opérateur doit le configurer.',
  '{source} refuses this connection since {when}, and the notes of its sites do not reach {source}. Disconnect it, then connect {source} again.':
    '{source} refuse cette connexion depuis {when}, et les notes de ses sites n’arrivent pas dans {source}. Déconnectez-la, puis connectez {source} de nouveau.',
  'Since {when}, {source} refuses a place that a site sends to, and its notes do not reach {source}. Give the connection access to that place in {source}, or choose another one here.':
    'Depuis {when}, {source} refuse un emplacement vers lequel un site envoie, et ses notes n’arrivent pas dans {source}. Donnez à la connexion l’accès à cet emplacement dans {source}, ou choisissez-en un autre ici.',
  '{source} ended this connection, and since {when} the notes of its sites do not reach {source}. Disconnect it, then connect {source} again.':
    '{source} a mis fin à cette connexion, et depuis {when} les notes de ses sites n’arrivent pas dans {source}. Déconnectez-la, puis connectez {source} de nouveau.',
  'Fruitback could not start the connection to {source}. Try again.':
    'Fruitback n’a pas pu lancer la connexion à {source}. Réessayez.',
  'The token could not be kept just now. Try again.': 'Le jeton n’a pas pu être gardé. Réessayez.',
  'Its sites keep their notes in the workspace again. The issues already in {source} stay there.':
    'Ses sites gardent de nouveau leurs notes dans l’espace de travail. Les tickets déjà dans {source} y restent.',
  'This console does not know this connector yet.': 'Cette console ne connaît pas encore ce connecteur.',

  // FRU-657: a task written by hand.
  'New task': 'Nouvelle tâche',
  'New task in {column}': 'Nouvelle tâche dans {column}',
  'This server keeps no task: write the task in the tracker of the site.':
    'Ce serveur ne garde aucune tâche : écrivez la tâche dans l’outil de suivi du site.',
  'This site is no longer here. Reload the page.': 'Ce site n’est plus là. Rechargez la page.',
  'This status was removed since the list was read. Create the task again: it takes the first status of its site.':
    'Ce statut a été retiré depuis la lecture de la liste. Créez la tâche de nouveau : elle prend le premier statut de son site.',
  'This status is hidden on its site. Create the task again: it takes the first status of its site.':
    'Ce statut est masqué sur son site. Créez la tâche de nouveau : elle prend le premier statut de son site.',
  'The task was not created. Try again.': 'La tâche n’a pas été créée. Réessayez.',
  Title: 'Titre',
  'Give the task a title.': 'Donnez un titre à la tâche.',
  'Optional. What to do, for a person or an agent.': 'Facultatif. Ce qu’il faut faire, pour une personne ou un agent.',
  'A task has no page and no pin. It is kept in Fruitback.':
    'Une tâche n’a ni page ni repère. Elle est gardée dans Fruitback.',
  'Create the task': 'Créer la tâche',
  'No text.': 'Aucun texte.',
  'Written by hand: no page and no pin.': 'Écrite à la main : ni page ni repère.',
  // FRU-672: a task of the workspace itself, with no site.
  'No site: the whole workspace': 'Aucun site : tout l’espace de travail',
  'No site: the whole workspace.': 'Aucun site : tout l’espace de travail.',

  // FRU-658: copy a task.
  'Copy the link to its page': 'Copier le lien vers sa page',
  'Copy the ID': 'Copier l’identifiant',
  'Copy as Markdown': 'Copier en Markdown',
  'Link copied.': 'Lien copié.',
  '{count} links copied.': '{count} liens copiés.',
  'No ID to copy: these notes have no reference here.':
    'Aucun identifiant à copier : ces notes n’ont pas de référence ici.',
  '{id} copied.': '{id} copié.',
  '{count} IDs copied.': '{count} identifiants copiés.',
  'Copied as Markdown.': 'Copié en Markdown.',
  '{count} notes copied as Markdown.': '{count} notes copiées en Markdown.',
  '{copied} of {count} notes copied as Markdown: the others did not load.':
    '{copied} notes sur {count} copiées en Markdown : les autres ne se sont pas chargées.',
  'The browser did not let Fruitback copy. Allow the clipboard for this page, then try again.':
    'Le navigateur n’a pas laissé Fruitback copier. Autorisez le presse-papiers pour cette page, puis réessayez.',
  'Notes on {url}': 'Notes sur {url}',
  'No note on this page.': 'Aucune note sur cette page.',
  'Element: {element}': 'Élément : {element}',
  'Component: {component}': 'Composant : {component}',
  'By: {name}': 'Par : {name}',
  'Written: {date}': 'Écrite le : {date}',
  'Position: approximate, found by its place on the page': 'Position : approximative, trouvée par sa place sur la page',
  'Position: element not found on this page': 'Position : élément introuvable sur cette page',
  'Picture: {url}': 'Capture : {url}',
  'No note.': 'Aucune note.',
  Team: 'Équipe',
  'Reply from {author}': 'Réponse de {author}',
  'Tasks with no page': 'Tâches sans page',
  'The notes did not load, and nothing was copied. Try again.':
    'Les notes ne se sont pas chargées, et rien n’a été copié. Réessayez.',

  // FRU-690: the health table and the catalogue of the Connectors screen.
  'An issue in a team': 'Un ticket dans une équipe',
  'An issue in a project': 'Un ticket dans un projet',
  'An issue in a repository': 'Un ticket dans un dépôt',
  'A task in a project': 'Une tâche dans un projet',
  'A task in a list': 'Une tâche dans une liste',
  'A card on a board': 'Une carte sur un tableau',
  'A row in a database': 'Une ligne dans une base de données',
  'A message in a channel': 'Un message dans un canal',
  Webhook: 'Webhook',
  'Tells any address when a note arrives': 'Prévient une adresse quand une note arrive',
  'A POST to your endpoint': 'Un POST vers votre adresse',
  'A routine of your team starts': 'Une routine de votre équipe démarre',
  'All kinds': 'Tous',
  Trackers: 'Outils de suivi',
  Developers: 'Développeurs',
  'The health of some connectors did not load.': 'L’état de certains connecteurs ne s’est pas chargé.',
  Connector: 'Connecteur',
  'Used by': 'Utilisé par',
  'Retry {name}': 'Réessayer {name}',
  'Retrying…': 'Nouvel essai…',
  '{count} new attempts were not started. Try again.': '{count} nouveaux essais n’ont pas démarré. Réessayez.',
  Retry: 'Réessayer',
  'Settings of {name}': 'Réglages de {name}',
  'Search trackers and tools': 'Chercher un outil',
  'Kind of connector': 'Type de connecteur',
  'No connector matches « {search} ».': 'Aucun connecteur ne correspond à « {search} ».',
  'Not read': 'Non lu',
  Healthy: 'En bonne santé',
  '1 call not delivered': '1 appel non livré',
  '{count} calls not delivered': '{count} appels non livrés',
  // FRU-714: when the last send to a connector arrived.
  'Last delivery': 'Dernière livraison',
  '1 send not delivered': '1 envoi non livré',
  '{count} sends not delivered': '{count} envois non livrés',
  Soon: 'Bientôt',
  // FRU-741: the group of the new kinds at the top of the catalogue, and « Soon » as a button.
  'New in Fruitback': 'Nouveautés',
  '{source}: soon': '{source} : bientôt',
  'Add another {source} (1 connected)': 'Ajouter un autre {source} (1 connecté)',
  'Add another {source} ({count} connected)': 'Ajouter un autre {source} ({count} connectés)',
  '1 connected': '1 connecté',
  '{count} connected': '{count} connectés',
  'Other ways to connect {source}': 'Autres façons de connecter {source}',
  // FRU-753: « Where the notes go », at step 3 of the setup.
  'Keep them in Fruitback': 'Les garder dans Fruitback',
  'They wait in this workspace. Send them to a tracker later, if you like.':
    'Elles attendent dans cet espace. Envoyez-les vers un outil de suivi plus tard, si vous le souhaitez.',
  'Send to Linear': 'Envoyer vers Linear',
  'An issue in a team. Linear asks you to allow Fruitback.':
    'Un ticket dans une équipe. Linear vous demande d’autoriser Fruitback.',
  'Send to GitHub': 'Envoyer vers GitHub',
  'An issue in a repository. GitHub asks you to install the App.':
    'Un ticket dans un dépôt. GitHub vous demande d’installer l’App.',
  'Notes go to {place}.': 'Les notes vont dans {place}.',
  'Choose the place below.': 'Choisissez la destination ci-dessous.',
  'This Fruitback keeps no notes itself: choose where they go before the first note.':
    'Ce Fruitback ne garde aucune note lui-même : choisissez où elles vont avant la première note.',
  'Choose the team of Linear': 'Choisissez l’équipe Linear',
  'Choose the repository': 'Choisissez le dépôt',
  'Team {key} of Linear': 'Équipe {key} de Linear',
  'A private repository': 'Un dépôt privé',
  'A public repository: its issues are public': 'Un dépôt public : ses tickets sont publics',
  '1 more is in the tab « Destinations » of the site.': '1 autre est dans l’onglet « Destinations » du site.',
  '{count} more are in the tab « Destinations » of the site.':
    '{count} autres sont dans l’onglet « Destinations » du site.',
  'Open it': 'L’ouvrir',
  'The connection did not start. Try again.': 'La connexion n’a pas démarré. Réessayez.',
  'Where the notes go was not saved. Try again.': 'Le choix de la destination n’a pas été enregistré. Réessayez.',
  'It went to {place}.': 'Elle est partie vers {place}.',
  ...JIRA,
  ...GITLAB,
  ...SLACK,
  ...CLICKUP,
  ...ASANA,
};

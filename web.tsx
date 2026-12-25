import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, type Command, command, plugin, type RouteShape, useCommand } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import {
	composerPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { Marker } from "./attach.tsx";
import { names, Tools } from "./contract.ts";
import { PhoneIcon } from "./icons.tsx";
import { messages } from "./messages.ts";
import { simulator } from "./plugin.ts";
import { APK_PICKER, FOLLOW, validId } from "./plugins/agent-simulator/core/wire.ts";
import { SimulatorPane } from "./simulator-pane.tsx";

const show: Command = {
	id: simulator.id("open"),
	icon: PhoneIcon,
	title: messages.message("title"),
	searchTerms: [messages.message("find")],
};
const pane = plugin(simulator.name).sidePart<string | undefined>("pane");
const route: RouteShape<string | undefined> = {
	parse: ([id, ...more]) =>
		more.length ||
		(id !== undefined && id !== APK_PICKER && !validId(id.startsWith(FOLLOW) ? id.slice(FOLLOW.length) : id))
			? undefined
			: { value: id, inner: [] },
	format: (id) => (id ? [id] : []),
};
function Commands({ open }: SideCommandsProps<string | undefined>) {
	useCommand(show, () => open());
	return null;
}
export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(SessionParts, [
		sidePart({
			token: pane,
			title: messages.message("title"),
			icon: PhoneIcon,
			component: SimulatorPane,
			route,
			commands: Commands,
			placement: "beside",
			keepMounted: false,
		}),
	]);
	command(self, show);
	composerPart(self, { slot: "attach", part: simulator.id("marker"), component: Marker });
	switchesPage(self, Tools, {
		makeRow: CheckRow,
		title: messages.message("tools"),
		icon: PhoneIcon,
		switches: names,
		note: messages.message("use"),
		hiddenLine: messages.message("denied"),
		labels: {
			list: { label: messages.message("list") },
			connect: { label: messages.message("connect") },
			act: { label: messages.message("act") },
			capture: { label: messages.message("capture") },
			release: { label: messages.message("release") },
		},
	});
});

import { Container, Text } from 'pixi.js'
import { Entity } from '../../core/Entity'
import { ICondition } from '../../types'
import { TextInput } from '../controls/TextInput'
import { Checkbox } from '../controls/Checkbox'
import { ScrollArea } from '../controls/ScrollArea'
import { layoutRichTextBlock } from '../controls/richTextLine'
import F from '../controls/functions'
import { styles } from '../style'
import G from '../../common/globals'
import { Editor } from './Editor'
import { DisplayPanelIcon } from './components/DisplayPanelIcon'

const ROW_HEIGHT = 26
const MAX_ROWS = 20
const ROW_WIDTH = 296
const CONDITION_ICON_SIZE = 18
const ICON_COL_WIDTH = 24
const COMPARATOR_COL_WIDTH = 18
const VALUE_COL_WIDTH = 40
const CONDITION_WIDTH = ICON_COL_WIDTH + COMPARATOR_COL_WIDTH + VALUE_COL_WIDTH
const TEXT_X = 24
const TEXT_ICON_SIZE = 16
/** Between a message and its condition's signs. */
const TEXT_GAP = 6
/** The list scrolls past this, the height of every row with a one-line message. */
const MAX_LIST_HEIGHT = (MAX_ROWS + 1) * ROW_HEIGHT

/*
    Every icon this file draws is named by the blueprint, in
    `control_behavior.parameters`, so every one of them is a name FD may not
    have - and `F.CreateIcon` ends in a bare `throw` for such a name. There is
    no try/catch anywhere above here: `UIContainer.createEditor` is a bare call,
    so a throw costs the whole dialog rather than one icon, and it costs it
    after `Dialog`'s constructor has already registered the dialog as open
    (issue #280). `F.SafeIcon` is what keeps the cost to the icon.

    Not hypothetical. `data.json` used to export no planet prototype at all, so
    `nauvis`, `vulcanus`, `fulgora` and `gleba` were in none of the collections
    `CreateIcon` searches and all four reached that throw - 19 icon references
    in the committed corpus use one (issue #231). It carries them since #652,
    but a planet a mod adds is still such a name.
*/

/** Icon(s) + comparator + value, laid out in fixed-width columns to line up across rows */
function createConditionDisplay(condition: ICondition | undefined): Container {
    const container = new Container()
    if (!condition || !condition.first_signal?.name) return container

    const firstName = condition.first_signal.name
    const icon = F.SafeIcon(firstName, () => F.CreateIcon(firstName, CONDITION_ICON_SIZE))
    icon.position.set(ICON_COL_WIDTH / 2, CONDITION_ICON_SIZE / 2)
    container.addChild(icon)

    const comparatorLabel = new Text({
        text: condition.comparator || '<',
        style: styles.dialog.label,
    })
    comparatorLabel.position.set(ICON_COL_WIDTH, (CONDITION_ICON_SIZE - comparatorLabel.height) / 2)
    container.addChild(comparatorLabel)

    const valueX = ICON_COL_WIDTH + COMPARATOR_COL_WIDTH
    const secondName = condition.second_signal?.name
    if (secondName) {
        const secondIcon = F.SafeIcon(secondName, () =>
            F.CreateIcon(secondName, CONDITION_ICON_SIZE)
        )
        secondIcon.position.set(valueX + CONDITION_ICON_SIZE / 2, CONDITION_ICON_SIZE / 2)
        container.addChild(secondIcon)
    } else {
        const constLabel = new Text({
            text: `${condition.constant ?? 0}`,
            style: styles.dialog.label,
        })
        constLabel.position.set(valueX, (CONDITION_ICON_SIZE - constLabel.height) / 2)
        container.addChild(constLabel)
    }

    return container
}

/** Draws the icon, message and signs of one condition. A long message makes the row higher. */
function createParameterRow(param: NonNullable<Entity['displayPanelParameters']>[number]): {
    row: Container
    height: number
} {
    const row = new Container()

    const iconName = param.icon?.name
    if (iconName) {
        const icon = F.SafeIcon(iconName, () => F.CreateIcon(iconName, 20))
        icon.position.set(10, 10)
        row.addChild(icon)
    }

    let height = ROW_HEIGHT
    if (param.text) {
        const message = layoutRichTextBlock(
            `"${param.text}"`,
            styles.dialog.label,
            TEXT_ICON_SIZE,
            { maxWidth: ROW_WIDTH - CONDITION_WIDTH - TEXT_X - TEXT_GAP }
        )
        message.block.position.set(TEXT_X, 2)
        row.addChild(message.block)
        height = Math.max(ROW_HEIGHT, Math.ceil(message.height) + 8)
    }

    const conditionDisplay = createConditionDisplay(param.condition)
    conditionDisplay.position.x = ROW_WIDTH - CONDITION_WIDTH
    row.addChild(conditionDisplay)

    return { row, height }
}

/**
 * Display Panel Editor.
 *
 * A circuit-connected panel's text and icon come from `control_behavior.parameters`
 * instead of the top-level `text`/`icon` fields this editor writes, so editing
 * those live per the connected signals is not something this UI can offer -
 * see the wiki's "custom text depending on circuit conditions". Showing the
 * conditions read-only at least answers "why does this panel say that".
 */
export class DisplayPanelEditor extends Editor {
    public constructor(entity: Entity) {
        const connected = entity.generateConnector
        const allParameters = (connected && entity.displayPanelParameters) || []
        const list = new Container()
        let listHeight = 0
        for (const param of allParameters.slice(0, MAX_ROWS)) {
            const { row, height } = createParameterRow(param)
            row.position.y = listHeight
            list.addChild(row)
            listHeight += height
        }
        if (allParameters.length > MAX_ROWS) {
            const more = new Text({
                text: `+${allParameters.length - MAX_ROWS} more`,
                style: styles.dialog.label,
            })
            more.position.y = listHeight
            list.addChild(more)
            listHeight += ROW_HEIGHT
        }
        const shownHeight = Math.min(listHeight, MAX_LIST_HEIGHT)
        const height = connected ? 222 + shownHeight : 214

        super(320, height, entity)

        const alwaysShow = new Checkbox(
            entity.displayPanelAlwaysShow,
            "Always show text in 'Alt-mode'"
        )
        alwaysShow.position.set(12, connected ? 160 : 168)
        this.addChild(alwaysShow)

        alwaysShow.on('changed', () => {
            this.m_Entity.displayPanelAlwaysShow = alwaysShow.checked
        })

        this.onEntityChange('displayPanelAlwaysShow', alwaysShowValue => {
            alwaysShow.checked = alwaysShowValue
        })

        if (connected) {
            this.addLabel(12, 190, 'Conditions (read only):')
            const scrollArea = new ScrollArea({
                width: ROW_WIDTH,
                height: shownHeight,
                trackX: ROW_WIDTH,
            })
            scrollArea.position.set(12, 210)
            scrollArea.content.addChild(list)
            scrollArea.contentHeight = listHeight
            this.addChild(scrollArea)
            return
        }

        this.addLabel(140, 46, 'Icon:')
        const icon = new DisplayPanelIcon(entity)
        icon.position.set(140, 65)
        this.addChild(icon)

        this.addLabel(140, 110, 'Text:')
        const textInput = new TextInput(G.app.renderer, 150, entity.displayPanelText || '', 100)
        textInput.position.set(140, 129)
        this.addChild(textInput)

        textInput.on('changed', () => {
            this.m_Entity.displayPanelText = textInput.text || undefined
        })

        this.onEntityChange('displayPanelText', text => {
            textInput.text = text || ''
        })
    }
}

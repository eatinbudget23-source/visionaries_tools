<?php
/**
 * Elementor widget. Loaded only when Elementor asks for it.
 *
 * @package VisionariesAiAssistant
 */

defined( 'ABSPATH' ) || exit;

/** Shows the same chat as the shortcode. */
class Visionaries_Ai_Elementor_Widget extends \Elementor\Widget_Base {

	/** Internal name. */
	public function get_name() {
		return 'visionaries_ai_chat';
	}

	/** Name in the editor. */
	public function get_title() {
		return 'Visionaries AI Chat';
	}

	/** Icon in the editor. */
	public function get_icon() {
		return 'eicon-comments';
	}

	/** Group in the editor. */
	public function get_categories() {
		return array( 'general' );
	}

	/** One setting: the height. */
	protected function register_controls() {
		$this->start_controls_section( 'chat', array( 'label' => esc_html__( 'Chat', 'visionaries-ai-assistant' ) ) );
		$this->add_control(
			'height',
			array(
				'label'   => esc_html__( 'Height in pixels', 'visionaries-ai-assistant' ),
				'type'    => \Elementor\Controls_Manager::NUMBER,
				'min'     => 320,
				'max'     => 1200,
				'default' => 600,
			)
		);
		$this->end_controls_section();
	}

	/** Prints the chat, or a placeholder while editing. */
	protected function render() {
		$height = absint( $this->get_settings_for_display( 'height' ) );
		if ( \Elementor\Plugin::$instance->editor->is_edit_mode() ) {
			echo '<div style="height:' . esc_attr( min( 1200, max( 320, $height ) ) ) . 'px;display:grid;place-items:center;border:1px dashed #9db0af;border-radius:12px">' . esc_html__( 'The chat appears here on the live page.', 'visionaries-ai-assistant' ) . '</div>';
			return;
		}
		echo Visionaries_Ai_Chat::shortcode( array( 'height' => $height ) ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- Escaped in the shortcode.
	}
}
